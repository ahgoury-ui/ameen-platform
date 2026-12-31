/**
 * What the provider sends. The signature is checked over the bytes as they came, before anything
 * is read from them. Of what is read, only what is needed is taken, each value in the form it has
 * to have; the name somebody gave themselves is not among it.
 */
import { ErrorCodes, PlatformError, type CryptoRegistry } from '@ameen/kernel';

export const SIGNATURE_HEADER = 'x-hub-signature-256';

/** Throws `unauthenticated` when the signature is missing, malformed or not that of the secret. In constant time. */
export function checkSignature(crypto: Pick<CryptoRegistry, 'importSecretKey' | 'verifyMac'>, secret: string, bytes: Uint8Array, header: string | undefined): void {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(header ?? '')?.[1];
  try {
    if (hex === undefined || secret === '') throw new Error('no signature');
    const key = crypto.importSecretKey({ alg: 'hmac-sha-256', kid: 'provider', bytes: new TextEncoder().encode(secret) });
    crypto.verifyMac(key, { alg: 'hmac-sha-256', kid: 'provider', value: Buffer.from(hex, 'hex').toString('base64url') }, bytes);
  } catch (error) {
    throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'whatsapp: the notice is not signed by the provider', { cause: error, details: { reason: 'signature' } });
  }
}

/** Who wrote, as the provider names them: by an id of its own, by the number, or by both. */
export interface Sender {
  readonly userId?: string;
  readonly number?: string;
}
export type Content =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'press'; readonly buttonId: string }
  /** A picture, sound, a place and whatever else holds no words. It is not opened. */
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'too_long' }
  /** The person has another number or another id from now on. */
  | { readonly kind: 'moved' }
  /** A sign put on a message. It is no message. */
  | { readonly kind: 'mark' };

export interface Incoming {
  readonly id: string;
  readonly from: Sender;
  /** When it was written, by the provider's clock, in milliseconds. Its seconds are whole. */
  readonly at: number;
  /** The message it quotes. */
  readonly quotes?: string;
  readonly content: Content;
}
export type DeliveryState = 'sent' | 'delivered' | 'read' | 'failed';
export interface Delivery {
  /** The provider's id of the message that was sent. */
  readonly id: string;
  readonly state: DeliveryState;
  /** When, by the provider's clock. */
  readonly at: number;
  readonly code?: number;
  /** The reference that was given with the message. */
  readonly ref?: string;
}
/** What one notice holds for one number of a business. */
export interface NoticePart {
  readonly numberId: string;
  readonly messages: readonly Incoming[];
  readonly deliveries: readonly Delivery[];
}

type Plain = Readonly<Record<string, unknown>>;
const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (value: unknown, name: string): unknown => (isPlain(value) && Object.hasOwn(value, name) ? value[name] : undefined);
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown, pattern: RegExp): string | undefined => (typeof value === 'string' && pattern.test(value) ? value : undefined);

const ID = /^[\x21-\x7e]{1,512}$/;
const NUMBER = /^\d{5,20}$/;
const NUMBER_ID = /^\d{1,32}$/;
const USER_ID = /^[A-Z]{2}\.[A-Za-z0-9._-]{1,160}$/;
/** As for the web channel. */
const MAX_TEXT = 16_000;

function secondsOf(value: unknown): number | undefined {
  const seconds = typeof value === 'string' && /^\d{1,12}$/.test(value) ? Number(value) : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  return seconds === undefined ? undefined : seconds * 1000;
}

function contentOf(message: Plain): Content {
  const { type } = message;
  if (type === 'text') {
    const said = own(message['text'], 'body');
    if (typeof said !== 'string' || said.trim() === '') return { kind: 'unreadable' };
    return said.length > MAX_TEXT ? { kind: 'too_long' } : { kind: 'text', text: said };
  }
  if (type === 'interactive') {
    const pressed = own(own(message['interactive'], 'button_reply'), 'id') ?? own(own(message['interactive'], 'list_reply'), 'id');
    return typeof pressed === 'string' && pressed.length <= 256 ? { kind: 'press', buttonId: pressed } : { kind: 'unreadable' };
  }
  if (type === 'reaction') return { kind: 'mark' };
  if (type === 'system') return ['user_changed_number', 'user_changed_user_id'].includes(String(own(message['system'], 'type'))) ? { kind: 'moved' } : { kind: 'mark' };
  return { kind: 'unreadable' };
}

function incomingOf(value: unknown): Incoming | undefined {
  if (!isPlain(value)) return undefined;
  const [id, at, number, userId, quotes] = [text(value['id'], ID), secondsOf(value['timestamp']), text(value['from'], NUMBER), text(value['from_user_id'], USER_ID), text(own(value['context'], 'id'), ID)];
  if (id === undefined || at === undefined || (number === undefined && userId === undefined)) return undefined;
  return { id, at, from: { ...(userId === undefined ? {} : { userId }), ...(number === undefined ? {} : { number }) }, ...(quotes === undefined ? {} : { quotes }), content: contentOf(value) };
}

const STATES: Readonly<Record<string, DeliveryState>> = { sent: 'sent', delivered: 'delivered', read: 'read', played: 'read', failed: 'failed' };

function deliveryOf(value: unknown): Delivery | undefined {
  if (!isPlain(value)) return undefined;
  const [id, at, state] = [text(value['id'], ID), secondsOf(value['timestamp']), Object.hasOwn(STATES, String(value['status'])) ? STATES[String(value['status'])] : undefined];
  if (id === undefined || at === undefined || state === undefined) return undefined;
  const code = own(list(value['errors'])[0], 'code');
  const ref = text(value['biz_opaque_callback_data'], ID);
  return { id, at, state, ...(Number.isSafeInteger(code) ? { code: code as number } : {}), ...(ref === undefined ? {} : { ref }) };
}

/**
 * The parts of a notice whose signature was checked. `lost` counts messages that have no id, no
 * time or no sender: they cannot be answered, and sending the notice again would not change that.
 */
export function readNotice(bytes: Uint8Array): { readonly parts: readonly NoticePart[]; readonly lost: number } {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'whatsapp: the notice is not JSON');
  }
  if (own(body, 'object') !== 'whatsapp_business_account') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'whatsapp: the notice is about something else');
  const parts: NoticePart[] = [];
  let lost = 0;
  for (const change of list(own(body, 'entry')).flatMap((entry) => list(own(entry, 'changes')))) {
    if (own(change, 'field') !== 'messages') continue;
    const value = own(change, 'value');
    const numberId = text(own(own(value, 'metadata'), 'phone_number_id'), NUMBER_ID);
    const messages = list(own(value, 'messages')).map(incomingOf);
    const deliveries = list(own(value, 'statuses')).map(deliveryOf);
    lost += messages.filter((one) => one === undefined).length;
    parts.push({ numberId: numberId ?? '', messages: messages.filter((one) => one !== undefined), deliveries: deliveries.filter((one) => one !== undefined) });
  }
  return { parts, lost };
}

/** The answer to the provider's question whether this address is the tenant's: its own challenge, when the word is right. `undefined` otherwise. */
export function answerChallenge(crypto: Pick<CryptoRegistry, 'constantTimeEqual' | 'hash'>, word: string, query: URLSearchParams): string | undefined {
  const [mode, given, challenge] = ['hub.mode', 'hub.verify_token', 'hub.challenge'].map((name) => (query.getAll(name).length === 1 ? (query.get(name) as string) : ''));
  // Digests are of one length, so the comparison does not tell how long the word is.
  const same = crypto.constantTimeEqual(crypto.hash('sha-256', given as string).value, crypto.hash('sha-256', word).value);
  return same && word !== '' && mode === 'subscribe' && /^[A-Za-z0-9_-]{1,100}$/.test(challenge as string) ? challenge : undefined;
}
