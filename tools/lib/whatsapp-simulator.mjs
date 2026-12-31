/**
 * A stand-in for the provider of WhatsApp, for tests and for whoever wants to try the channel
 * without an account. It is as strict as the provider's public documentation says: it checks who
 * asks, refuses what is over a limit, and takes nothing 24 hours after the customer last wrote.
 * Its telephones write, press, and send again what was sent before. It knows nothing of the platform.
 */
import { createHmac, randomBytes } from 'node:crypto';

/** As documented by the provider on 2026-12-31. Written down here a second time on purpose: a mistake in the platform's own list would show. */
const MOST = { text: 4096, buttonsText: 1024, buttons: 3, buttonTitle: 20, buttonId: 256, listText: 4096, listButton: 20, sections: 10, sectionTitle: 24, rows: 10, rowTitle: 24, rowText: 72, rowId: 200, linkText: 1024, linkLabel: 20, reference: 512 };
const DAY = 24 * 3_600_000;

/** @typedef {{ readonly kind: 'text' | 'buttons' | 'list' | 'link', readonly id: string, readonly text: string, readonly choices: readonly { readonly id: string, readonly title: string, readonly description?: string }[], readonly url?: string, readonly label?: string, readonly ref: string, readonly at: number }} Received */
/** @typedef {{ readonly status: number, readonly body: string } | 'cut'} Answer `cut`: the connection ends without an answer */
/** @typedef {{ readonly do: 'refuse', readonly status: number, readonly code: number } | { readonly do: 'lose' } | { readonly do: 'garbage' } | { readonly do: 'vanish' }} Fault `lose`: it is taken and the answer never comes. `vanish`: neither */
/** @typedef {(body: string, headers: Record<string, string>) => Promise<{ readonly status: number }>} Deliver brings a notice to the platform */

/**
 * What is wrong with the content of a message, as the provider would find.
 * @param {any} body
 * @returns {{ readonly wrong: string } | Omit<Received, 'id' | 'at' | 'ref'>}
 */
function contentOf(body) {
  /** @param {unknown} value @param {number} most */
  const fits = (value, most) => typeof value === 'string' && value.trim() !== '' && value.length <= most;
  if (body.type === 'text') return fits(body.text?.body, MOST.text) && ['undefined', 'boolean'].includes(typeof body.text.preview_url) ? { kind: 'text', text: body.text.body, choices: [] } : { wrong: 'text.body' };
  if (body.type !== 'interactive') return { wrong: 'type' };
  const { type, body: { text } = { text: undefined }, action } = body.interactive ?? {};
  if (type === 'button') {
    const buttons = (action?.buttons ?? []).map((/** @type {any} */ one) => (one.type === 'reply' ? one.reply : {}));
    if (!fits(text, MOST.buttonsText) || buttons.length < 1 || buttons.length > MOST.buttons) return { wrong: 'button' };
    if (!buttons.every((/** @type {any} */ one) => fits(one.title, MOST.buttonTitle) && fits(one.id, MOST.buttonId))) return { wrong: 'button.reply' };
    if (new Set(buttons.map((/** @type {any} */ one) => one.id)).size !== buttons.length) return { wrong: 'button ids are not different' };
    if (new Set(buttons.map((/** @type {any} */ one) => one.title)).size !== buttons.length) return { wrong: 'button titles are not different' };
    return { kind: 'buttons', text, choices: buttons };
  }
  if (type === 'list') {
    const sections = action?.sections ?? [];
    const rows = sections.flatMap((/** @type {any} */ section) => section.rows ?? []);
    if (sections.length > MOST.sections || !sections.every((/** @type {any} */ section) => fits(section.title, MOST.sectionTitle) && section.rows?.length > 0)) return { wrong: 'list.sections' };
    if (!fits(text, MOST.listText) || !fits(action?.button, MOST.listButton) || rows.length < 1 || rows.length > MOST.rows) return { wrong: 'list' };
    if (!rows.every((/** @type {any} */ row) => fits(row.title, MOST.rowTitle) && fits(row.id, MOST.rowId) && (row.description === undefined || fits(row.description, MOST.rowText)))) return { wrong: 'list.rows' };
    if (new Set(rows.map((/** @type {any} */ row) => row.id)).size !== rows.length) return { wrong: 'row ids are not different' };
    return { kind: 'list', text, choices: rows, label: action.button };
  }
  if (type === 'cta_url') {
    const { display_text: label, url } = action?.parameters ?? {};
    if (!fits(text, MOST.linkText) || !fits(label, MOST.linkLabel) || action?.name !== 'cta_url' || !/^https?:/.test(url ?? '') || !URL.canParse(url)) return { wrong: 'cta_url' };
    return { kind: 'link', text, choices: [], url, label };
  }
  return { wrong: 'interactive.type' };
}

/** One telephone. It holds what it was sent, and writes as its owner would. */
class Phone {
  /** @type {Received[]} */
  received = [];
  lastWroteAt = 0;
  #count = 0;

  /** @param {Simulator} home @param {string} number @param {string | undefined} userId */
  constructor(home, number, userId) {
    this.home = home;
    this.number = number;
    this.userId = userId;
  }

  /** The number in a notice, and the id of the person where the provider gives one. */
  get names() {
    return { from: this.number, ...(this.userId === undefined ? {} : { from_user_id: this.userId }) };
  }

  /**
   * Sends one message of any kind. The same `id` is the same message once more. `at` is when it was written.
   * @param {Record<string, unknown>} content @param {{ id?: string, at?: number, quotes?: string }} [more]
   */
  async send(content, { id, at = this.home.now(), quotes } = {}) {
    this.lastWroteAt = Math.max(this.lastWroteAt, at);
    this.#count += 1;
    // The ids of the provider hold the number, in base64: whoever keeps one keeps the number.
    const own = id ?? `wamid.${Buffer.from(`${this.number}:${this.#count}:${randomBytes(6).toString('hex')}`).toString('base64')}`;
    const message = { id: own, ...this.names, timestamp: String(Math.floor(at / 1000)), ...(quotes === undefined ? {} : { context: { id: quotes } }), ...content };
    const answer = await this.home.notify({ contacts: [{ profile: { name: 'Name Of A Profile' }, wa_id: this.number }], messages: [message] });
    return { ...answer, id: own };
  }

  /** @param {string} text @param {{ id?: string, at?: number, quotes?: string }} [more] */
  say(text, more) {
    return this.send({ type: 'text', text: { body: text } }, more);
  }

  /** Presses a button or a row, by its title or by the text beside it. The last message that has it, or the one given. @param {string} title @param {Received} [on] @param {{ id?: string, at?: number }} [more] */
  tap(title, on = this.received.findLast(({ choices }) => choices.some((one) => one.title === title || one.description === title)), more = {}) {
    const choice = on?.choices.find((one) => one.title === title || one.description === title);
    if (!on || !choice) throw new Error(`there is nothing to press that says ${title}`);
    const type = on.kind === 'list' ? 'list_reply' : 'button_reply';
    return this.send({ type: 'interactive', interactive: { type, [type]: { id: choice.id, title: choice.title } } }, { ...more, quotes: on.id });
  }

  get last() {
    return this.received.at(-1);
  }
}

class Simulator {
  /** @type {Map<string, Phone>} */
  #phones = new Map();
  /** @type {Fault[]} */
  #faults = [];
  /** @type {Set<Promise<unknown>>} */
  #under = new Set();
  /** Every request to send, also those that were refused. @type {{ readonly body: any, readonly refused?: number }[]} */
  requests = [];

  /** @param {{ appSecret: string, accessToken: string, numberId: string, deliver: Deliver, now: () => number, statuses: boolean }} options */
  constructor(options) {
    this.options = options;
    this.now = options.now;
  }

  /** @param {string} number @param {string} [userId] */
  phone(number, userId) {
    const known = this.#phones.get(number);
    if (known) return known;
    const phone = new Phone(this, number, userId);
    this.#phones.set(number, phone);
    return phone;
  }

  /** What becomes of the next requests, one each. @param {...Fault} faults */
  next(...faults) {
    this.#faults.push(...faults);
  }

  /** A signed notice about this number, or about another. @param {object} value @param {string} [numberId] @returns {{ body: string, headers: Record<string, string> }} */
  notice(value, numberId = this.options.numberId) {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '100', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550000000', phone_number_id: numberId }, ...value } }] }] });
    return { body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', this.options.appSecret).update(body).digest('hex')}` } };
  }

  /** @param {object} value */
  notify(value) {
    const { body, headers } = this.notice(value);
    return this.options.deliver(body, headers);
  }

  /** @param {Received} message @param {string} status @param {string} number @param {number} [code] */
  status({ id, ref }, status, number, code) {
    return this.notify({ statuses: [{ id, status, timestamp: String(Math.floor(this.now() / 1000)), recipient_id: number, biz_opaque_callback_data: ref, ...(code === undefined ? {} : { errors: [{ code, title: 'an error' }] }) }] });
  }

  /** When every status that is on its way has arrived. */
  async settled() {
    while (this.#under.size > 0) await Promise.allSettled([...this.#under]);
  }

  /** @param {number} status @param {number} code @param {string} message @param {any} body @returns {Answer} */
  #refuse(status, code, message, body) {
    this.requests.push({ body, refused: code });
    return { status, body: JSON.stringify({ error: { message, type: 'OAuthException', code, fbtrace_id: 'A' } }) };
  }

  /** One request to the provider's interface. @param {{ method: string, url: string, headers: Readonly<Record<string, string | string[] | undefined>>, body: string }} request @returns {Answer} */
  answer({ method, url, headers, body: text }) {
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return this.#refuse(400, 100, 'not JSON', undefined);
    }
    if (method !== 'POST' || !new RegExp(`^/v\\d+\\.\\d+/${this.options.numberId}/messages$`).test(new URL(url, 'http://localhost').pathname)) return this.#refuse(404, 100, 'unknown path', body);
    if (headers['authorization'] !== `Bearer ${this.options.accessToken}`) return this.#refuse(401, 190, 'the access token is not valid', body);
    const fault = this.#faults.shift();
    if (fault?.do === 'refuse') return this.#refuse(fault.status, fault.code, 'an error that was asked for', body);
    if (fault?.do === 'vanish') return 'cut';
    const content = contentOf(body);
    const ref = body.biz_opaque_callback_data ?? '';
    if (body.messaging_product !== 'whatsapp' || (body.to === undefined) === (body.recipient === undefined) || ![undefined, 'individual'].includes(body.recipient_type) || ref.length > MOST.reference) return this.#refuse(400, 100, 'Invalid parameter', body);
    if ('wrong' in content) return this.#refuse(400, 131009, `Parameter value is not valid: ${content.wrong}`, body);
    const phone = body.to === undefined ? [...this.#phones.values()].find(({ userId }) => userId === body.recipient) : this.#phones.get(body.to);
    if (!phone) return this.#refuse(400, 131026, 'Message undeliverable', body);
    if (this.now() - phone.lastWroteAt > DAY) return this.#refuse(400, 131047, 'Re-engagement message', body);
    const received = { ...content, id: `wamid.${randomBytes(18).toString('base64url')}`, ref, at: this.now() };
    phone.received.push(received);
    this.requests.push({ body });
    if (this.options.statuses) this.#tell(received, phone.number);
    if (fault?.do === 'lose') return 'cut';
    if (fault?.do === 'garbage') return { status: 200, body: '<html>' };
    return { status: 200, body: JSON.stringify({ messaging_product: 'whatsapp', contacts: [{ input: phone.number, wa_id: phone.number }], messages: [{ id: received.id }] }) };
  }

  /** @param {Received} received @param {string} number */
  #tell(received, number) {
    const telling = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      for (const status of ['sent', 'delivered']) await this.status(received, status, number);
    })().catch(() => undefined).finally(() => this.#under.delete(telling));
    this.#under.add(telling);
  }
}

/**
 * @param {object} options
 * @param {string} options.appSecret
 * @param {string} options.accessToken
 * @param {string} options.numberId
 * @param {Deliver} options.deliver
 * @param {() => number} [options.now]
 * @param {boolean} [options.statuses] whether it says what became of each message
 */
export const createWhatsAppSimulator = ({ now = Date.now, statuses = true, ...options }) => new Simulator({ now, statuses, ...options });

/** @typedef {Simulator} WhatsAppSimulator */
/** @typedef {Phone} SimulatedPhone */
