/** What a web client sends to speak and to be spoken to. It names an answer or a sentence of ours, and never the words that are to be said. */
import { LOCALE, SESSION_ID, fieldsOf, invalidBody, optional, text } from '../body.js';
import { SAYINGS, type Saying } from './words.js';

const TURN_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;
const MOST_PARTS = 200;

export interface StartBody {
  readonly sessionId: string;
  readonly locale?: string;
  /** Of the notice that was shown and agreed to. */
  readonly version: string;
}
export interface ListenBody {
  readonly sessionId: string;
  readonly locale?: string;
  readonly sound: Uint8Array;
}
export interface SpeakBody {
  readonly sessionId: string;
  readonly locale?: string;
  readonly what: { readonly say: Saying } | { readonly turnId: string; readonly part: number };
}

const common = (fields: ReturnType<typeof fieldsOf>): { readonly sessionId: string; readonly locale?: string } => ({ sessionId: text(fields, 'sessionId', SESSION_ID), ...optional(fields, 'locale', LOCALE) });

export function readStartBody(value: unknown): StartBody {
  const fields = fieldsOf(value, 'body', ['sessionId', 'locale', 'version']);
  return { ...common(fields), version: text(fields, 'version', VERSION) };
}

export function readListenBody(value: unknown): ListenBody {
  const fields = fieldsOf(value, 'body', ['sessionId', 'locale', 'sound']);
  const { sound } = fields;
  if (typeof sound !== 'string' || sound === '' || sound.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(sound)) throw invalidBody('sound');
  return { ...common(fields), sound: Buffer.from(sound, 'base64') };
}

export function readSpeakBody(value: unknown): SpeakBody {
  const fields = fieldsOf(value, 'body', ['sessionId', 'locale', 'say', 'turnId', 'part']);
  const { say, part = 0 } = fields;
  if (say !== undefined) {
    if (!(SAYINGS as readonly unknown[]).includes(say) || Object.hasOwn(fields, 'turnId') || Object.hasOwn(fields, 'part')) throw invalidBody('say');
    return { ...common(fields), what: { say: say as Saying } };
  }
  if (!Number.isSafeInteger(part) || (part as number) < 0 || (part as number) >= MOST_PARTS) throw invalidBody('part');
  return { ...common(fields), what: { turnId: text(fields, 'turnId', TURN_ID), part: part as number } };
}
