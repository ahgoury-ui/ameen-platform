/**
 * The telephone of the demo tenants without an account: a stand-in for the provider of the line and
 * a page from which somebody calls, speaks by typing, presses keys and hangs up. The server does not
 * know the difference: requests are signed, and the channel is turned on by two made-up people
 * through the same approval as anywhere else. With it the shop's chat can be spoken to as well, by
 * the offline provider, which knows no speech. For demonstrations only.
 */
import { randomBytes } from 'node:crypto';
import { callWords } from '@ameen/channels';
import { platformScope, tenantScope, withTenant } from '@ameen/kernel';
import { callPage } from './call-page.mjs';
import { telnyxForm, telnyxKeys } from './call-simulator-telnyx.mjs';
import { createCallSimulator } from './call-simulator.mjs';
import { demoStaff } from './demo.mjs';
import { send } from './http-client.mjs';

/** The demo tenant where calls and the voice are on from the beginning. In the others they are off, as in every new tenant. */
const ON_FROM_THE_START = 'demo-shop';
const MAX_BODY = 16_384;
/** So many calls of this page are remembered. */
const MOST_CALLS = 50;

/** @typedef {import('./demo-sign-in.mjs').Reply} Reply */
/** @typedef {{ readonly host: string, readonly port: number }} Address */
/** @typedef {import('./call-simulator.mjs').SimulatedCall} Call */
/** @param {number} status @param {unknown} value @returns {Reply} */
const json = (status, value) => ({ status, type: 'application/json', text: JSON.stringify(value) });

/** @param {import('node:http').IncomingMessage} request */
async function bodyOf(request) {
  let text = '';
  for await (const part of request.setEncoding('utf8')) {
    text += part;
    if (text.length > MAX_BODY) throw new Error('the body is too large');
  }
  return JSON.parse(text);
}

/** One tenant's number at the provider, with a secret made for this run. */
class Line {
  /** @type {Map<string, Call>} */
  #calls = new Map();

  /** @param {string} tenant @param {string} number @param {() => Address} address @param {boolean} telnyx */
  constructor(tenant, number, address, telnyx) {
    const keys = telnyx ? telnyxKeys() : undefined;
    this.number = number;
    this.secret = keys?.secret ?? randomBytes(32).toString('hex');
    this.ref = `env:${tenant}_CALL_SIGNATURE`;
    /** What the console asks for. @type {Readonly<Record<string, string>>} */
    this.values = keys ? { provider: 'telnyx', number, publicKey: keys.publicKey } : { number, signatureSecretRef: this.ref };
    this.simulator = createCallSimulator({
      secret: this.secret, number, ...(keys ? { form: telnyxForm({ failover: callWords('cut', 'en') }) } : {}), ask: async (path, body, headers) => {
        const answer = await send(address(), `${tenant}.localhost:${address().port}`, path, { body, headers });
        this.status = answer.status;
        return answer;
      },
    });
  }

  /** What the last request was answered with. @type {number | undefined} */
  status;

  /** Does one thing a caller can do, and says what was heard. @param {any} act */
  async act(act) {
    const known = this.#calls.get(String(act?.call ?? ''));
    if (act?.do === 'dial') {
      const call = this.simulator.call();
      this.#calls.set(call.id, call);
      for (const [id] of this.#calls) if (this.#calls.size > MOST_CALLS) this.#calls.delete(id);
      return this.#told(call, await call.dial());
    }
    if (!known || known.ended) return undefined;
    if (act.do === 'press' && /^[0-9*#]{1,20}$/.test(String(act.keys))) return this.#told(known, await known.press(String(act.keys).slice(0, known.waits?.dtmf.maxDigits)));
    if (act.do === 'say' && typeof act.text === 'string' && act.text.trim() !== '' && known.waits?.speech) return this.#told(known, await known.say(act.text.slice(0, 1000), typeof act.certainty === 'number' ? act.certainty : null));
    if (act.do === 'silence') return this.#told(known, await known.silence());
    if (act.do === 'lose') return this.#told(known, await known.lose());
    if (act.do === 'again') return { ...this.#told(known, []), again: (await known.again()).status };
    if (act.do === 'hangUp') return this.#told(known, (await known.hangUp(), []));
    return undefined;
  }

  /** @param {Call} call @param {readonly import('./call-simulator.mjs').Said[]} said */
  #told(call, said) {
    return { call: call.id, said, ended: call.ended, speaks: call.waits?.speech !== undefined, status: this.status };
  }
}

/** Two of the demo's staff decide it, as in the console. @param {import('@ameen/server').PlatformServer['modules']} modules @param {string} tenant @param {Line} line */
async function turnOn({ store, policy: { approvals }, calls, voice }, tenant, line) {
  const known = (await store.platform.tenants.get(platformScope(), /** @type {any} */ (tenant)))?.tenant;
  if (!known) throw new Error(`${tenant} is not there`);
  const scope = tenantScope(tenant);
  const [maker, checker] = [demoStaff('demo-admin', tenant, ['tenant_admin']), demoStaff('demo-privacy', tenant, ['privacy'])];
  await withTenant(known, async () => {
    for (const { kind, channel, settings } of [
      { kind: 'channel.calls.set', channel: calls, settings: { ...line.values, minutesPerDay: 600 } },
      { kind: 'channel.voice.set', channel: voice, settings: { provider: 'offline', minutesPerDay: 60 } },
    ]) {
      const { version } = await channel.settings.view(scope);
      const change = await approvals.submit(scope, { kind, payload: { settings, replaces: version, passes: { ...('passesFor' in channel ? channel.passesFor(settings) : channel.passes) } }, reason: 'a demonstration without an account', maker });
      await approvals.decide(scope, change.id, { checker, approve: true });
      await approvals.apply(scope, change.id, { by: maker });
    }
  });
}

/** @param {{ readonly tenants: readonly string[], readonly telnyx?: boolean }} options */
export function createDemoCalls({ tenants, telnyx = false }) {
  /** @type {Address} */
  let address = { host: '127.0.0.1', port: 0 };
  // Numbers of a country code that nobody has.
  const lines = new Map(tenants.map((tenant, index) => [tenant, new Line(tenant, String(99955500101 + index), () => address, telnyx)]));
  return Object.freeze({
    environment: Object.fromEntries([...lines.values()].map(({ ref, secret }) => [ref.slice('env:'.length), secret])),
    settings: { tenantSecretPrefixes: { env: '{tenant}_' } },
    /** @param {import('node:http').IncomingMessage} request @returns {Promise<Reply | undefined>} */
    async answer(request) {
      const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
      const [first, tenant = '', rest] = pathname.slice(1).split('/');
      const line = first === 'call' && rest === undefined ? lines.get(tenant) : undefined;
      if (!line) return undefined;
      if (request.method === 'GET') return { status: 200, type: 'text/html', text: callPage(tenant, line.values, tenant === ON_FROM_THE_START, searchParams.get('lang') === 'ar' ? 'ar' : 'en') };
      // JSON only: no other page of the browser can send it here.
      if (request.method !== 'POST' || request.headers['content-type'] !== 'application/json') return json(400, { error: 'not_usable' });
      const told = await line.act(await bodyOf(request));
      return told ? json(200, told) : json(400, { error: 'nothing_to_do' });
    },
    /** @param {Pick<import('@ameen/server').PlatformServer, 'modules' | 'address'>} server */
    async open({ modules, address: { port } }) {
      address = { host: '127.0.0.1', port };
      await turnOn(modules, ON_FROM_THE_START, /** @type {Line} */ (lines.get(ON_FROM_THE_START)));
    },
  });
}
