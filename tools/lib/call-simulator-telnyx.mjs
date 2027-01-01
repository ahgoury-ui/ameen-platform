/**
 * The second form of the stand-in for the provider of a telephone line: Telnyx's TeXML, as its
 * public documentation says it on 2027-01-01 (decision 0130). Its lists are written down here a
 * second time on purpose: a mistake in the platform's own would show. It takes less than the
 * provider does, and only what the documentation names.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const VOICES = { 'Telnyx.Ultra.Clara': 'en-US', 'Telnyx.Bayan.Alia': 'ar', 'Telnyx.Bayan.Ahmed': 'ar', 'Telnyx.Bayan.Lana': 'ar', 'Telnyx.Bayan.Hind': 'ar' };
const ALLOWED = { Say: ['voice'], Gather: ['input', 'action', 'timeout', 'numDigits', 'maxDigits', 'finishOnKey', 'speechTimeout', 'transcriptionEngine', 'language'], Redirect: ['method'], Hangup: [] };
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** Ours: the documentation names no limit. */
const MOST_LETTERS = 1500;

/** @typedef {{ readonly name: string, readonly with: Record<string, string>, readonly inside: (Node | string)[] }} Node */

const fault = (/** @type {string} */ what) => new Error(`the provider would not take this script: ${what}`);
/** @param {string} text */
function plain(text) {
  if (/[<\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(text) || /&(?!#\d+;|(?:amp|lt|gt|quot|apos);)/.test(text)) throw fault(`no XML: ${text}`);
  return text.replace(/&(?:#(\d+)|(\w+));/g, (_all, number, name) => (number ? String.fromCodePoint(Number(number)) : /** @type {any} */ (ENTITIES)[name]));
}

/** Reads the little XML there is in such a script, and refuses everything else. @param {string} text @returns {Node} */
function readXml(text) {
  const begun = /^<\?xml version="1\.0" encoding="UTF-8"\?>/.exec(text);
  if (!begun) throw fault('no XML');
  /** @type {Node} */
  const root = { name: '', with: {}, inside: [] };
  const open = [root];
  const signs = /<(\/?)([A-Za-z]+)((?:\s+[A-Za-z]+="[^"<]*")*)\s*(\/?)>|([^<]+)/gy;
  signs.lastIndex = begun[0].length;
  let at = signs.lastIndex;
  for (let found = signs.exec(text); found; found = signs.exec(text)) {
    at = signs.lastIndex;
    const [, closes, name = '', more = '', empty, words] = found;
    const here = /** @type {Node} */ (open.at(-1));
    if (words !== undefined) here.inside.push(plain(words));
    else if (closes) {
      if (open.pop()?.name !== name || open.length === 0) throw fault(`</${name}> closes nothing`);
    } else {
      const node = { name, with: Object.fromEntries([...more.matchAll(/([A-Za-z]+)="([^"]*)"/g)].map(([, key = '', value = '']) => [key, plain(value)])), inside: [] };
      here.inside.push(node);
      if (!empty) open.push(node);
    }
  }
  const [only, ...rest] = root.inside;
  if (at !== text.length || open.length !== 1 || rest.length > 0 || typeof only !== 'object' || only.name !== 'Response') throw fault('not one <Response>');
  return only;
}

const whole = (/** @type {string | undefined} */ value, /** @type {number} */ least, /** @type {number} */ most) => /^\d+$/.test(value ?? '') && Number(value) >= least && Number(value) <= most;
const isAddress = (/** @type {string | undefined} */ value) => value !== undefined && URL.canParse(value) && !/[{}]/.test(value);

/** @param {Node} node @param {boolean} bargeIn */
function said({ with: { voice = '' }, inside }, bargeIn) {
  const text = inside.join('');
  const language = /** @type {Record<string, string>} */ (VOICES)[voice];
  if (inside.some((one) => typeof one !== 'string') || text.trim() === '' || text.length > MOST_LETTERS) throw fault('<Say> without words, or with too many');
  if (/\{\{|\}\}/.test(text)) throw fault('<Say> with something to fill in');
  if (language === undefined) throw fault(`<Say voice="${voice}">`);
  return { action: 'talk', text, language, bargeIn };
}

/** @param {Node} node @returns {any[]} */
function gathered({ with: { input = '', action, timeout, numDigits, maxDigits, finishOnKey = '#', speechTimeout, transcriptionEngine, language = '' }, inside }) {
  const speech = input.includes('speech');
  const most = numDigits ?? maxDigits;
  if (!['dtmf', 'dtmf speech'].includes(input) || !isAddress(action) || !whole(timeout, 1, 120) || !whole(most, 1, 128) || (numDigits !== undefined && maxDigits !== undefined) || !/^[0-9*#]*$/.test(finishOnKey)) throw fault('<Gather>');
  if (speech ? transcriptionEngine !== 'Google' || !['en', 'ar'].includes(language) || !whole(speechTimeout, 1, 60) : speechTimeout !== undefined || transcriptionEngine !== undefined || language !== '') throw fault('<Gather> and its speech');
  const spoken = inside.map((one) => {
    if (typeof one === 'string' || one.name !== 'Say') throw fault('<Gather> holds only <Say>');
    return said(one, true);
  });
  return [...spoken, { action: 'input', type: speech ? ['dtmf', 'speech'] : ['dtmf'], eventUrl: [action], dtmf: { maxDigits: Number(most), timeOut: Number(timeout), ends: finishOnKey }, ...(speech ? { speech: { language } } : {}) }];
}

/** A script as the actions of the first form. @param {string} text @returns {any[]} */
export function actionsOf(text) {
  const verbs = readXml(text).inside;
  return verbs.flatMap((node, index) => {
    if (typeof node === 'string') throw fault('words outside of <Say>');
    const may = /** @type {Record<string, readonly string[]>} */ (ALLOWED)[node.name];
    if (!may || Object.keys(node.with).some((name) => !may.includes(name))) throw fault(`<${node.name}> or something in it`);
    if (node.name === 'Say') return [said(node, false)];
    if (node.name === 'Gather') return gathered(node);
    if (index !== verbs.length - 1) throw fault(`something after <${node.name}>, where nothing is done any more`);
    if (node.name === 'Hangup') return [];
    const [url] = node.inside;
    if (node.with['method'] !== 'POST' || node.inside.length !== 1 || typeof url !== 'string' || !isAddress(url)) throw fault('<Redirect>');
    return [{ action: 'notify', payload: {}, eventUrl: [url], eventMethod: 'POST' }];
  });
}

/** A pair of keys as an account has one: the public one as the portal shows it, the other as this stand-in keeps it. */
export function telnyxKeys() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const secret = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  return { secret, publicKey: createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') };
}

/** @param {{ readonly failover?: string }} [options] what the document says that the owner put at the provider for when nobody can be reached @returns {import('./call-simulator.mjs').Form} */
export const telnyxForm = ({ failover = 'Nobody can be reached.' } = {}) => Object.freeze({
  id: () => `v3:${randomUUID()}_-${randomUUID()}`, tries: 1, skipsSilence: true, failover,
  read({ status, text, headers }) {
    if (status !== 200) return undefined;
    const type = headers?.['content-type'] ?? '';
    if (!type.startsWith('application/xml')) throw fault(`its type is ${type}`);
    return actionsOf(text);
  },
  body({ to, from, id }, { digits, text, confidence, status, dial }) {
    const own = { AccountSid: '00000000-0000-4000-8000-000000000000', CallSid: id, CallSidLegacy: id, ConnectionId: '1000000000000000000', From: `+${from}`, To: `+${to}` };
    const more = status !== undefined ? { CallStatus: status, CallbackSource: 'call-progress-events', HangupSource: 'caller' }
      : dial ? { CallStatus: 'ringing', CallerId: `+${from}`, CallingPartyType: 'pstn' }
        : digits !== undefined ? { Digits: digits.replace(/#$/, '') }
          : text !== undefined ? { SpeechResult: text, ...(typeof confidence === 'number' ? { Confidence: String(confidence) } : {}) } : {};
    return new URLSearchParams({ ...own, ...more }).toString();
  },
  headers(body, secret, now) {
    const time = String(Math.floor(now / 1000));
    const key = createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' });
    return { 'content-type': 'application/x-www-form-urlencoded', 'telnyx-timestamp': time, 'telnyx-signature-ed25519': sign(null, Buffer.from(`${time}|${body}`), key).toString('base64') };
  },
});
