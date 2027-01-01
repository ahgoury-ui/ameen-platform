/**
 * A stand-in for the provider of a telephone line, for tests and for whoever wants to try calls
 * without an account. It is as strict as the provider's public documentation says: it signs what it
 * asks, refuses a script it would not take, asks twice when nobody answers, and does the actions
 * one after the other. Its caller presses, speaks, stays silent and hangs up. It hears no sound:
 * what was said is given to it as words with a certainty. It knows nothing of the platform.
 * The call is the same for every provider; how one asks, signs and is answered is its form.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';

/** As documented by the provider on 2026-12-31. Written down here a second time on purpose: a mistake in the platform's own list would show. */
const MOST = { say: 1500, digits: 20, digitSeconds: 10, silence: [0.4, 10], start: [1, 60], duration: [1, 60] };
const SPEAKS = ['ar', 'en-US', 'en-GB'];
const HEARS = /^(?:en-(?:US|GB|AU|CA|IN|IE|NZ|PH|ZA)|ar-(?:SA|AE|BH|DZ|EG|IQ|JO|KW|LB|MA|OM|QA|TN))$/;
/** A script that only asks again goes on for no longer than this. */
const MOST_ROUNDS = 60;

/** @typedef {{ readonly text: string, readonly language: string, readonly whole: boolean }} Said */
/** @typedef {{ readonly status: number, readonly text: string, readonly headers?: import('node:http').IncomingHttpHeaders }} Reply */
/** @typedef {(path: string, body: string, headers: Record<string, string>) => Promise<Reply>} Ask asks the platform, at the path of its own address */
/** @typedef {{ readonly path: string, readonly body: string }} Request */

/**
 * How one provider asks and is answered. `read` gives a script as the actions of the first form,
 * whatever it was written in, and throws for one the provider would not take. `tries`: how often it
 * asks for the same. `failover`: what it says when nobody could be reached, where that stands at
 * the provider and not in the script. `skipsSilence`: of silence nothing is brought, and it goes on
 * to what comes next.
 * @typedef {{ readonly to: string, readonly from: string, readonly id: string, readonly at: number }} About
 * @typedef {{ readonly digits?: string, readonly timedOut?: boolean, readonly text?: string, readonly confidence?: number | null, readonly silence?: boolean, readonly speech?: boolean, readonly again?: object, readonly dial?: boolean, readonly status?: string }} What
 * @typedef {{
 *   readonly id: () => string, readonly tries: number, readonly skipsSilence: boolean, readonly failover?: string,
 *   readonly read: (answer: Reply) => any[] | 'go on' | undefined,
 *   readonly body: (about: About, what: What) => string,
 *   readonly headers: (body: string, secret: string, now: number) => Record<string, string>,
 * }} Form
 */

const part = (/** @type {unknown} */ value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** What is wrong with a script, as the provider would find. @param {any} script @returns {string | undefined} */
export function wrongIn(script) {
  if (!Array.isArray(script)) return 'no list of actions';
  const within = (/** @type {unknown} */ value, /** @type {readonly number[]} */ [least = 0, most = 0]) => typeof value === 'number' && value >= least && value <= most;
  const isAddress = (/** @type {any} */ one) => Array.isArray(one.eventUrl) && one.eventUrl.length === 1 && URL.canParse(one.eventUrl[0]) && one.eventMethod === 'POST';
  for (const [index, one] of script.entries()) {
    if (one?.action === 'talk') {
      if (typeof one.text !== 'string' || one.text.trim() === '' || one.text.length > MOST.say) return `talk.text ${index}`;
      if (!SPEAKS.includes(one.language) || typeof one.bargeIn !== 'boolean') return `talk ${index}`;
    } else if (one?.action === 'input') {
      const { type, dtmf, speech } = one;
      if (!Array.isArray(type) || type.length === 0 || type.some((/** @type {string} */ each) => !['dtmf', 'speech'].includes(each)) || !isAddress(one)) return `input ${index}`;
      if (type.includes('dtmf') && !(within(dtmf?.maxDigits, [1, MOST.digits]) && within(dtmf?.timeOut, [0, MOST.digitSeconds]))) return `input.dtmf ${index}`;
      if (type.includes('speech') && !(HEARS.test(speech?.language) && within(speech.endOnSilence, MOST.silence) && within(speech.startTimeout, MOST.start) && within(speech.maxDuration, MOST.duration))) return `input.speech ${index}`;
      if (type.includes('speech') !== (speech !== undefined)) return `input.speech ${index}`;
    } else if (one?.action === 'notify') {
      if (typeof one.payload !== 'object' || one.payload === null || !isAddress(one)) return `notify ${index}`;
    } else return `action ${index}`;
  }
  return undefined;
}

/** Vonage's. @type {Form} */
const VONAGE = Object.freeze({
  id: () => `CON-${randomUUID()}`, tries: 2, skipsSilence: false,
  /** @param {Reply} answer */
  read({ status, text }) {
    if (status === 204) return 'go on';
    if (status !== 200) return undefined;
    const script = JSON.parse(text);
    const wrong = wrongIn(script);
    if (wrong !== undefined) throw new Error(`the provider would not take this script: ${wrong}\n${text}`);
    return script;
  },
  /** @param {About} about @param {What} what */
  body({ to, from, id, at }, { digits, timedOut = false, text, confidence, silence, speech, again, dial, status }) {
    const own = { conversation_uuid: id, uuid: id.slice(4), timestamp: new Date(at).toISOString() };
    if (status !== undefined) return JSON.stringify({ status, conversation_uuid: id, from, to, direction: 'inbound' });
    if (dial) return JSON.stringify({ from, to, ...own });
    if (digits !== undefined) return JSON.stringify({ dtmf: { digits, timed_out: timedOut }, speech: { results: [] }, ...own });
    // Without a certainty it gives none.
    if (text !== undefined) return JSON.stringify({ dtmf: { digits: '', timed_out: false }, speech: { timeout_reason: 'end_on_silence_timeout', results: [{ text, ...(typeof confidence === 'number' ? { confidence: String(confidence) } : {}) }] }, ...own });
    if (silence) return JSON.stringify({ dtmf: { digits: '', timed_out: true }, ...(speech ? { speech: { timeout_reason: 'start_timeout' } } : {}), ...own });
    return JSON.stringify({ ...again, ...own });
  },
  /** @param {string} body @param {string} secret @param {number} now */
  headers(body, secret, now) {
    const head = part({ alg: 'HS256', typ: 'JWT' });
    const claims = part({ iss: 'Vonage', iat: Math.floor(now / 1000), jti: randomUUID(), payload_hash: createHash('sha256').update(body).digest('hex') });
    return { 'content-type': 'application/json', authorization: `Bearer ${head}.${claims}.${createHmac('sha256', secret).update(`${head}.${claims}`).digest('base64url')}` };
  },
});

/** One call. It keeps what was said, and does what its caller does. */
class Call {
  /** Everything that was said, the oldest first. @type {Said[]} */
  said = [];
  ended = false;
  /** What is listened to now. @type {any} */
  waits;
  /** What comes when nothing could be brought. @type {any[]} */
  #after = [];
  /** Every request that was made, for one to be brought a second time. @type {Request[]} */
  requests = [];
  /** @param {Simulator} home @param {string} from */
  constructor(home, from) {
    this.home = home;
    this.from = from;
    this.id = home.form.id();
  }

  /** Runs what happens, and gives what was said meanwhile. @param {() => Promise<void>} what @returns {Promise<readonly Said[]>} */
  async #heard(what) {
    const before = this.said.length;
    await what();
    return this.said.slice(before);
  }

  /** Asks the platform, as often as the provider does when there is no answer. @param {string} path @param {What} what @returns {Promise<any[] | 'go on' | 'nobody'>} */
  async #ask(path, what) {
    const { form } = this.home;
    const request = { path, body: this.home.bodyOf(this, what) };
    this.requests.push(request);
    for (let attempt = 0; attempt < form.tries; attempt += 1) {
      const script = form.read(await this.home.bring(request));
      if (script !== undefined) return script;
    }
    return form.failover === undefined ? 'nobody' : [{ action: 'talk', text: form.failover, language: 'en-US', bargeIn: false }];
  }

  /** @param {any[]} script */
  async #play(script, rounds = 0) {
    this.waits = undefined;
    for (const [index, one] of script.entries()) {
      if (one.action === 'talk') this.said.push({ text: one.text, language: one.language, whole: one.bargeIn === false });
      else if (one.action === 'input') {
        [this.waits, this.#after] = [one, script.slice(index + 1)];
        return;
      } else {
        if (rounds >= MOST_ROUNDS) throw new Error('the platform is asked again without an end');
        const next = await this.#ask(this.home.pathOf(one.eventUrl[0]), { again: one.payload });
        if (Array.isArray(next)) return void (await this.#play(next, rounds + 1));
      }
    }
    await this.#over('completed');
  }

  /** @param {string} status */
  async #over(status) {
    if (this.ended) return;
    this.ended = true;
    this.waits = undefined;
    await this.home.bring({ path: this.home.eventPath, body: this.home.bodyOf(this, { status }) });
  }

  dial() {
    return this.#heard(async () => {
      const script = await this.#ask(this.home.answerPath, { dial: true });
      if (Array.isArray(script)) await this.#play(script);
      else this.ended = true;
    });
  }

  /** @param {What} what */
  #bring(what) {
    if (!this.waits) throw new Error(this.ended ? 'the call has ended' : 'nothing is listened to');
    const path = this.home.pathOf(this.waits.eventUrl[0]);
    return this.#heard(async () => {
      const next = await this.#ask(path, what);
      await this.#play(Array.isArray(next) ? next : this.#after);
    });
  }

  /** @param {string} digits */
  press(digits) {
    if (this.waits && digits.length > this.waits.dtmf.maxDigits) throw new Error('more keys than are taken');
    return this.#bring({ digits, timedOut: digits.length < (this.waits?.dtmf.maxDigits ?? 0) });
  }

  /** What was said, as the provider understood it. @param {string} text @param {number | null} [confidence] */
  say(text, confidence = 0.95) {
    if (this.waits && !this.waits.type.includes('speech')) throw new Error('nobody listens to words now');
    return this.#bring({ text, confidence });
  }

  /** Nobody says anything. */
  silence() {
    return this.waits && this.home.form.skipsSilence ? this.lose() : this.#bring({ silence: true, speech: this.waits?.speech !== undefined });
  }

  /** Something was said, and never reached the platform. */
  lose() {
    return this.#heard(() => this.#play(this.#after));
  }

  /** Brings a request once more, and gives only what the platform answers. @param {number} [index] */
  async again(index = -1) {
    const request = this.requests.at(index);
    if (!request) throw new Error('there is no such request');
    return this.home.bring(request);
  }

  hangUp() {
    return this.#over('completed');
  }
}

class Simulator {
  /** @param {{ secret: string, number: string, ask: Ask, now?: () => number, answerPath?: string, eventPath?: string, form?: Form }} options */
  constructor({ secret, number, ask, now = Date.now, form = VONAGE, answerPath = '/v1/calls/answer', eventPath = '/v1/calls/event' }) {
    this.form = form;
    this.secret = secret;
    this.number = number;
    this.ask = ask;
    this.now = now;
    this.answerPath = answerPath;
    this.eventPath = eventPath;
  }

  /** @param {string} address */
  pathOf(address) {
    const { pathname, search } = new URL(address);
    return `${pathname}${search}`;
  }

  /** What the provider would send about a call. @param {{ readonly id: string, readonly from: string, readonly to?: string }} call @param {What} what */
  bodyOf({ id, from, to = this.number }, what) {
    return this.form.body({ to, from, id, at: this.now() }, what);
  }

  /** The headers by which the platform knows the provider. @param {string} body */
  sign(body) {
    return this.form.headers(body, this.secret, this.now());
  }

  /** @param {Request} request @returns {Promise<Reply>} */
  async bring({ path, body }) {
    return this.ask(path, body, this.sign(body)).catch(() => ({ status: 503, text: '' }));
  }

  /** @param {string} [from] */
  call(from = '971500000009') {
    return new Call(this, from);
  }
}

/** @typedef {Call} SimulatedCall */
/** @typedef {Simulator} CallSimulator */
/** @param {ConstructorParameters<typeof Simulator>[0]} options */
export const createCallSimulator = (options) => new Simulator(options);
