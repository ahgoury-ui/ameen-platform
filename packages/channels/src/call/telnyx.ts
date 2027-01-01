/**
 * A second provider of telephone lines, Telnyx, in the form of TeXML: a request with the fields of
 * a form, signed with Ed25519, and a script in XML. As its public documentation says it, looked up
 * on 2027-01-01 at developers.telnyx.com; which page says what, and what none of them says, stands
 * in decision 0130. There is no key here with which a call could be made.
 */
import { cryptoRegistry, type CryptoRegistry, type VerifyKey } from '@ameen/kernel';
import { CALL_LIMITS, MOST_WORDS, oneHeader, refuseUnsigned, sayable } from './line.js';
import type { CallLine, Caught, Script, ScriptItem, Signed } from './script.js';

/** The public key of an account as its portal shows it: 32 bytes in Base64. */
export const TELNYX_KEY = /^[A-Za-z0-9+/]{43}=$/;
/** What stands before those 32 bytes in the form in which keys are read (RFC 8410). */
const BEFORE_KEY = '302a300506032b6570032100';
const CALL_ID = /^[A-Za-z0-9:._-]{8,200}$/;
/** From this certainty on a yes could be made of words. What this provider gives is a mean over all of them, so it is never taken for that. */
const COULD_BE_A_YES = 0.8;
/** `timeout` of Gather is one number for both: until somebody begins, and between two keys. */
const OPEN_SECONDS = 5;
const SPEECH_ENDS_SECONDS = 2;
/** Named, because the documentation does not say who hears when nobody is. Its list has each language once, without a region. */
const HEARING = 'Google';
const VOICE = 'Telnyx.Ultra.Clara';
/** Voices for Arabic speak as somebody of one country. These are the ones the documentation names. */
const ARABIC: Readonly<Record<string, string>> = { ae: 'Telnyx.Bayan.Alia', eg: 'Telnyx.Bayan.Ahmed', jo: 'Telnyx.Bayan.Lana', qa: 'Telnyx.Bayan.Hind' };

type Checks = Pick<CryptoRegistry, 'importPublicKey' | 'verify'>;
type Say = Extract<ScriptItem, { kind: 'say' }>;
type Listen = Extract<ScriptItem, { kind: 'listen' }>;

const isArabic = (locale: string): boolean => /^ar\b/i.test(locale);
const voiceOf = (locale: string): string => (isArabic(locale) ? (ARABIC[locale.slice(3).toLowerCase()] ?? 'Telnyx.Bayan.Alia') : VOICE);

/** The fields of a form. One that is there twice is read as if it were not there. */
function fieldsOf(bytes: Uint8Array): (name: string) => string | undefined {
  let form = new URLSearchParams();
  try {
    form = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    // Nothing stands in it, then.
  }
  return (name) => {
    const [value, ...more] = form.getAll(name);
    return more.length > 0 ? undefined : value;
  };
}

function keyOf(crypto: Checks, key: string): VerifyKey {
  if (!TELNYX_KEY.test(key)) return refuseUnsigned('no_key');
  try {
    return crypto.importPublicKey({ alg: 'ed25519', kid: 'provider', spki: Buffer.concat([Buffer.from(BEFORE_KEY, 'hex'), Buffer.from(key, 'base64')]).toString('base64url') });
  } catch (error) {
    return refuseUnsigned('no_key', error);
  }
}

/** Whether the line can check anything with it: what is set and approved is what is taken later. */
export function isTelnyxKey(key: string, crypto: Checks = cryptoRegistry): boolean {
  try {
    keyOf(crypto, key);
    return true;
  } catch {
    return false;
  }
}

function checkSigned(crypto: Checks, { key, bytes, headers, now }: Signed): void {
  const time = oneHeader(headers, 'telnyx-timestamp');
  const signature = oneHeader(headers, 'telnyx-signature-ed25519');
  if (!/^\d{1,12}$/.test(time) || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return refuseUnsigned('no_signature');
  const provider = keyOf(crypto, key);
  try {
    crypto.verify({ alg: 'ed25519', kid: 'provider', value: Buffer.from(signature, 'base64').toString('base64url') }, Buffer.concat([Buffer.from(`${time}|`), bytes]), provider);
  } catch (error) {
    return refuseUnsigned('signature', error);
  }
  return Math.abs(now - Number(time) * 1000) <= CALL_LIMITS.signedMs ? undefined : refuseUnsigned('time');
}

/**
 * Without keys and without words it is silence: that is what comes when a caller says nothing and
 * the script goes on to its next line. Words that got lost at the provider look the same.
 */
function caughtOf(field: (name: string) => string | undefined): Caught {
  const keys = field('Digits') ?? '';
  if (keys !== '') return /^[0-9*#]{1,128}$/.test(keys) ? { kind: 'keys', keys } : { kind: 'lost' };
  const text = (field('SpeechResult') ?? '').trim();
  if (text === '') return { kind: 'nothing' };
  const given = (field('Confidence') ?? '').trim();
  const mean = given === '' ? Number.NaN : Number(given);
  // A low mean says that something was heard badly. A high one does not say that everything was heard well.
  return { kind: 'words', text: text.slice(0, MOST_WORDS), ...(mean >= 0 && mean < COULD_BE_A_YES ? { certainty: mean } : {}) };
}

const escaped = (text: string): string => text.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
/** No sign that XML has no place for, and no braces: the provider fills in `{{From}}` and its like, and so would say what somebody else wrote there. */
const textOf = (text: string): string => escaped(sayable(text).replace(/[{}]/g, ' ').replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, ' '));
/** What has nothing left to say is left out: the provider may refuse a script with an empty part. */
const sayIt = ({ text, locale }: Say): string => {
  const words = textOf(text);
  return words.trim() === '' ? '' : `<Say voice="${voiceOf(locale)}">${words}</Say>`;
};

function gather({ step, locale, speech, one, digits }: Listen, spoken: readonly Say[], stepUrl: (step: number) => string): string {
  const seconds = one || digits !== undefined ? CALL_LIMITS.slowKeySeconds : OPEN_SECONDS;
  const keys = one ? 'numDigits="1" finishOnKey=""' : digits === undefined ? `maxDigits="${CALL_LIMITS.keys}" finishOnKey="#"` : `numDigits="${digits}" finishOnKey="#"`;
  const words = speech ? ` speechTimeout="${SPEECH_ENDS_SECONDS}" transcriptionEngine="${HEARING}" language="${isArabic(locale) ? 'ar' : 'en'}"` : '';
  return `<Gather input="${speech ? 'dtmf speech' : 'dtmf'}" action="${escaped(stepUrl(step))}" timeout="${seconds}" ${keys}${words}>${spoken.map(sayIt).join('')}</Gather>`;
}

/** What may be interrupted and stands right before the listening goes into it. All the rest is said to its end before. */
function written(script: Script, stepUrl: (step: number) => string): string {
  const again = (step: number): string => `<Redirect method="POST">${escaped(stepUrl(step))}</Redirect>`;
  let out = '';
  let open: Say[] = [];
  const close = (): void => {
    out += open.map(sayIt).join('');
    open = [];
  };
  for (const item of script) {
    if (item.kind === 'say') {
      if (item.whole === true) close();
      open.push(item);
      if (item.whole === true) close();
      continue;
    }
    if (item.kind === 'listen') {
      out += gather(item, open, stepUrl);
      open = [];
    } else close();
    // Nothing after this is done by the provider: the script that comes takes over.
    return `${out}${again(item.step)}`;
  }
  close();
  return `${out}<Hangup/>`;
}

const document = (verbs: string): string => `<?xml version="1.0" encoding="UTF-8"?><Response>${verbs}</Response>`;

export function createTelnyxLine(crypto: Checks = cryptoRegistry): CallLine {
  const callOf = (field: (name: string) => string | undefined): string | undefined => {
    const id = field('CallSid');
    return id !== undefined && CALL_ID.test(id) ? id : undefined;
  };
  return Object.freeze({
    form: 'application/xml',
    nothing: document(''),
    check: (signed) => checkSigned(crypto, signed),
    readCall(bytes) {
      const field = fieldsOf(bytes);
      const [call, to = ''] = [callOf(field), field('To')];
      return call !== undefined && /^\+?\d{3,20}$/.test(to) ? { call, to: to.replace('+', '') } : undefined;
    },
    readStep(bytes) {
      const field = fieldsOf(bytes);
      const call = callOf(field);
      return call === undefined ? undefined : { call, caught: caughtOf(field) };
    },
    readEvent(bytes) {
      const field = fieldsOf(bytes);
      const call = callOf(field);
      return call === undefined ? undefined : { call, over: ['completed', 'busy', 'no-answer', 'canceled', 'failed'].includes(field('CallStatus') ?? '') };
    },
    write: (script, { stepUrl }) => document(written(script, stepUrl)),
  } satisfies CallLine);
}
