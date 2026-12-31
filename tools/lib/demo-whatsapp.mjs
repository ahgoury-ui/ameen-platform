/**
 * WhatsApp of the demo tenants without an account: a stand-in for the provider and a page with a
 * telephone, on which somebody writes, presses and signs in as a customer would. The server does not
 * know the difference: notices are signed, answers go out over HTTP, and the channel is turned on by
 * two made-up people through the same approval as anywhere else. For demonstrations only.
 */
import { randomBytes } from 'node:crypto';
import { platformScope, tenantScope, withTenant } from '@ameen/kernel';
import { createCustomerPages } from './demo-customers.mjs';
import { demoStaff } from './demo.mjs';
import { send } from './http-client.mjs';
import { phonePage } from './phone-page.mjs';
import { createWhatsAppSimulator } from './whatsapp-simulator.mjs';

/** The demo tenant where the channel is on from the beginning. In the others it is off, as in every new tenant. */
export const ON_FROM_THE_START = 'demo-shop';
const API = '/provider';
const SECRETS = Object.freeze({ appSecretRef: 'APP_SECRET', webhookWordRef: 'WEBHOOK_WORD', accessTokenRef: 'ACCESS_TOKEN' });
const FAULTS = Object.freeze({ busy: { do: 'refuse', status: 429, code: 130429 }, lose: { do: 'lose' } });
const MAX_BODY = 16_384;

/** @typedef {import('./demo-sign-in.mjs').Reply} Reply */
/** @typedef {{ readonly host: string, readonly port: number }} Address */
/** @param {number} status @param {unknown} value @returns {Reply} */
const json = (status, value) => ({ status, type: 'application/json', text: JSON.stringify(value) });

/** @param {import('node:http').IncomingMessage} request */
async function bodyOf(request) {
  let text = '';
  for await (const part of request.setEncoding('utf8')) {
    text += part;
    if (text.length > MAX_BODY) throw new Error('the body is too large');
  }
  return text;
}

/** One tenant's number at the provider, with its secrets, made for this run. */
class Line {
  /** What was written on each telephone, with the id under which it can be sent once more. @type {Map<string, { readonly id: string, readonly at: number, readonly text: string, readonly again: () => Promise<{ readonly status: number }> }[]>} */
  #written = new Map();

  /** @param {string} tenant @param {string} numberId @param {() => Address} address */
  constructor(tenant, numberId, address) {
    this.numberId = numberId;
    this.values = Object.fromEntries(Object.keys(SECRETS).map((name) => [name, randomBytes(24).toString('hex')]));
    this.refs = Object.fromEntries(Object.entries(SECRETS).map(([name, end]) => [name, `env:${tenant}_${end}`]));
    this.simulator = createWhatsAppSimulator({
      appSecret: /** @type {string} */ (this.values['appSecretRef']), accessToken: /** @type {string} */ (this.values['accessTokenRef']), numberId,
      deliver: (body, headers) => send(address(), `${tenant}.localhost:${address().port}`, '/v1/whatsapp/webhook', { body, headers }),
    });
  }

  /** Everything on one telephone, the oldest first. @param {string} number */
  seen(number) {
    const own = (this.#written.get(number) ?? []).map(({ at, text }) => ({ mine: true, at, text }));
    const given = this.simulator.phone(number).received.map(({ id, kind, text, choices, url, label, at }) => ({ mine: false, at, id, kind, text, choices, ...(url === undefined ? {} : { url }), ...(label === undefined ? {} : { label }) }));
    return [...own, ...given].sort((a, b) => a.at - b.at);
  }

  /** @param {string} number @param {any} act */
  async act(number, act) {
    const phone = this.simulator.phone(number);
    const written = this.#written.get(number) ?? [];
    this.#written.set(number, written);
    const fault = /** @type {import('./whatsapp-simulator.mjs').Fault | undefined} */ (Object.hasOwn(FAULTS, act.fault ?? '') ? FAULTS[/** @type {keyof typeof FAULTS} */ (act.fault)] : undefined);
    if (fault) this.simulator.next(fault);
    if (act.again === true) return written.at(-1)?.again();
    const at = Date.now();
    if (typeof act.say === 'string' && act.say.trim() !== '') {
      const text = act.say.slice(0, 4096);
      const answer = await phone.say(text, { at });
      if (answer.status === 200) written.push({ id: answer.id, at, text, again: () => phone.say(text, { id: answer.id, at }) });
      return answer;
    }
    const on = phone.received.find(({ id }) => id === act.message);
    const choice = on?.choices.find(({ id }) => id === act.choice);
    if (!on || !choice) return undefined;
    const answer = await phone.tap(choice.title, { ...on, choices: [choice] }, { at });
    if (answer.status === 200) written.push({ id: answer.id, at, text: choice.title, again: () => phone.tap(choice.title, { ...on, choices: [choice] }, { id: answer.id, at }) });
    return answer;
  }
}

/** Two of the demo's staff turn the channel on, as in the console. @param {import('@ameen/server').PlatformServer['modules']} modules @param {string} tenant @param {Line} line */
async function turnOn({ store, policy: { approvals }, whatsapp }, tenant, line) {
  const known = (await store.platform.tenants.get(platformScope(), /** @type {any} */ (tenant)))?.tenant;
  if (!known) throw new Error(`${tenant} is not there`);
  const scope = tenantScope(tenant);
  await withTenant(known, async () => {
    const { version } = await whatsapp.settings.view(scope);
    const [maker, checker] = [demoStaff('demo-admin', tenant, ['tenant_admin']), demoStaff('demo-privacy', tenant, ['privacy'])];
    const change = await approvals.submit(scope, { kind: 'channel.whatsapp.set', payload: { settings: { numberId: line.numberId, ...line.refs }, replaces: version, passes: { ...whatsapp.passes } }, reason: 'a demonstration without an account', maker });
    await approvals.decide(scope, change.id, { checker, approve: true });
    await approvals.apply(scope, change.id, { by: maker });
  });
}

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./demo.mjs').createDemoSignIn>} options.signIn
 * @param {readonly string[]} options.tenants
 * @param {string} options.site where these pages are
 * @param {(title: string, body: string, language?: string) => string} options.page
 */
export function createDemoWhatsApp({ signIn, tenants, site, page }) {
  /** @type {Address} */
  let address = { host: '127.0.0.1', port: 0 };
  const lines = new Map(tenants.map((tenant, index) => [tenant, new Line(tenant, String(100_000_000_000_001 + index), () => address)]));
  const customers = createCustomerPages(signIn, tenants, site, page);
  /** @param {import('node:http').IncomingMessage} request @param {string} tenant @param {Line} line @param {URLSearchParams} query @param {string} rest */
  const telephone = async (request, tenant, line, query, rest) => {
    if (request.method === 'GET' && rest === '') return { status: 200, type: 'text/html', text: phonePage(tenant, { numberId: line.numberId, ...line.refs }, query.get('lang') === 'ar' ? 'ar' : 'en') };
    // JSON only: no other page of the browser can send it here.
    const act = request.method === 'POST' && rest === '' && request.headers['content-type'] === 'application/json' ? JSON.parse(await bodyOf(request)) : undefined;
    const number = String(act?.number ?? query.get('number') ?? '');
    if (!/^\d{5,15}$/.test(number)) return json(400, { error: 'number' });
    if (request.method === 'GET' && rest === 'messages') return json(200, { items: line.seen(number) });
    if (!act) return json(404, { error: 'not_found' });
    const answer = await line.act(number, act);
    return answer ? json(200, { status: answer.status }) : json(400, { error: 'nothing_to_send' });
  };
  return Object.freeze({
    /** What the server's process has to be given: where the secrets of the demo lie. */
    environment: Object.fromEntries([...lines].flatMap(([, line]) => Object.entries(line.refs).map(([name, ref]) => [ref.slice('env:'.length), /** @type {string} */ (line.values[name])]))),
    settings: { whatsappApi: `${site}${API}/v26.0`, tenantSecretPrefixes: { env: '{tenant}_' } },
    /** The sign-in of the demo's customers, with a page of its own for whoever does not write from a web page. */
    signIn: Object.freeze({ ...signIn, issuer: /** @type {typeof signIn.issuer} */ (/** @type {unknown} */ (customers.issuer)) }),
    /** @param {import('node:http').IncomingMessage} request @returns {Promise<Reply | undefined>} */
    async answer(request) {
      const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
      const at = `${request.method} ${pathname}`;
      if (at === 'GET /customer') return customers.choose(searchParams);
      if (at === 'POST /customer') return customers.chosen(new URLSearchParams(await bodyOf(request)));
      if (at === 'POST /customer/token') return customers.exchange(new URLSearchParams(await bodyOf(request)));
      const [first, second = '', rest = ''] = pathname.slice(1).split('/');
      const line = first === 'phone' ? lines.get(second) : [...lines.values()].find(({ numberId }) => pathname.startsWith(API) && pathname.endsWith(`/${numberId}/messages`));
      if (!line) return undefined;
      if (first === 'phone') return telephone(request, second, line, searchParams, rest);
      const answer = line.simulator.answer({ method: request.method ?? 'GET', url: pathname.slice(API.length), headers: request.headers, body: await bodyOf(request) });
      if (answer !== 'cut') return { status: answer.status, type: 'application/json', text: answer.body };
      request.socket.destroy();
      return json(500, {});
    },
    /** @param {Pick<import('@ameen/server').PlatformServer, 'modules' | 'address'>} server */
    async open({ modules, address: { port } }) {
      address = { host: '127.0.0.1', port };
      await turnOn(modules, ON_FROM_THE_START, /** @type {Line} */ (lines.get(ON_FROM_THE_START)));
    },
  });
}
