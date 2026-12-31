/** A running server whose shop is reached by WhatsApp, with the simulator in place of the provider and no network at all. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { tenantScope, withTenant, platformScope, type JsonObject, type Tenant } from '@ameen/kernel';
import type { TransportReply, TransportRequest } from '@ameen/action-gateway';
import type { ServerOptions } from '@ameen/server';
import { DEMO_TENANTS, demoStaff } from '../lib/demo.mjs';
import { createCustomerPages } from '../lib/demo-customers.mjs';
import { send, type Answer, type Call } from '../lib/http-client.mjs';
import { createWhatsAppSimulator, type Received, type SimulatedPhone, type WhatsAppSimulator } from '../lib/whatsapp-simulator.mjs';
import { adminWorld, type AdminWorld } from './admin-helpers.js';

export const SHOP = 'demo-shop';
export const PROVIDER = 'https://93.184.215.14/v26.0';
const CUSTOMERS = 'https://93.184.215.15';
export const NUMBER_ID = '109876543210987';
export const WEBHOOK = '/v1/whatsapp/webhook';
export const SECRETS = { 'demo-shop_APP_SECRET': 'app-secret-of-the-shop', 'demo-shop_WORD': 'word-of-the-shop', 'demo-shop_TOKEN': 'access-token-of-the-shop' };
export const REFS = { numberId: NUMBER_ID, appSecretRef: 'env:demo-shop_APP_SECRET', webhookWordRef: 'env:demo-shop_WORD', accessTokenRef: 'env:demo-shop_TOKEN' };
const HOUR = 3_600_000;

export interface Lines extends AdminWorld {
  readonly simulator: WhatsAppSimulator;
  readonly customers: ReturnType<typeof createCustomerPages>;
  /** Writes, and gives what the telephone was sent until nothing was left to do. */
  write(phone: SimulatedPhone, text: string, more?: { readonly id?: string; readonly at?: number; readonly quotes?: string }): Promise<readonly Received[]>;
  press(phone: SimulatedPhone, title: string, on?: Received): Promise<readonly Received[]>;
  /** When everything that came has been answered. */
  quiet(): Promise<void>;
  now(): number;
  later(ms: number): Promise<void>;
  /** The page of a link, as a browser at the tenant's host opens it. */
  page(path: string, call?: Call): Promise<Answer>;
  /** Goes through the sign-in of a link up to the page that comes last. `more` stands in its address beside what the identity provider gives. */
  through(link: string, who: string, more?: Record<string, string>): Promise<Answer>;
  /** The same, and gives the digits that page shows. */
  digitsOf(link: string, who: string): Promise<string>;
  readonly tenant: Tenant;
  /** Signs a customer in on a telephone, by the link the assistant sends. */
  enter(phone: SimulatedPhone, who: string): Promise<void>;
  readonly lineOf: (number: string) => Promise<string>;
  readonly sent: readonly TransportRequest[];
}
export const said = (messages: readonly Received[]): string => messages.map(({ text }) => text).join('\n\n');

export interface LinesOptions {
  readonly config?: Record<string, unknown>;
  readonly settings?: Record<string, unknown>;
  readonly statuses?: boolean;
  readonly wrapStore?: ServerOptions['wrapStore'];
  readonly tenants?: readonly (keyof typeof DEMO_TENANTS)[];
  /** More for the server, such as models outside that are answered here. */
  readonly server?: Partial<ServerOptions>;
  /** Changes what the identity provider of the customers puts into a token. */
  readonly inToken?: () => Record<string, unknown>;
  /** Leaves the channel as it is in a new tenant. */
  readonly off?: boolean;
}

export async function lines(t: TestContext, { config = {}, settings = {}, statuses = true, off = false, server: more = {}, inToken = () => ({}), wrapStore, tenants = [SHOP] }: LinesOptions = {}): Promise<Lines> {
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const claims = (): Record<string, number> => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 3600 });
  const sent: TransportRequest[] = [];
  const host = `${SHOP}.localhost`;
  let world: AdminWorld | undefined;
  const simulator = createWhatsAppSimulator({
    appSecret: SECRETS['demo-shop_APP_SECRET'], accessToken: SECRETS['demo-shop_TOKEN'], numberId: NUMBER_ID, now, statuses,
    deliver: (body, headers) => send((world as AdminWorld).server.address, host, WEBHOOK, { body, headers }),
  });
  const transport = async (request: TransportRequest): Promise<TransportReply> => {
    sent.push(request);
    const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
    if (request.url.startsWith(`${CUSTOMERS}/customer/token`)) {
      const { status, text } = customers.exchange(new URLSearchParams(request.body ?? ''));
      return { status, headers: {}, body: bytes(text) };
    }
    if (!request.url.startsWith(PROVIDER)) throw new Error(`nothing is at ${request.url}`);
    const answer = simulator.answer({ method: request.method, url: request.url, headers: request.headers, body: request.body ?? '' });
    if (answer === 'cut') throw new Error('the connection ended');
    return { status: answer.status, headers: { 'content-type': 'application/json' }, body: bytes(answer.body) };
  };
  world = await adminWorld(t, { config, claims, tenants, settings: { tenantSecretPrefixes: { env: '{tenant}_' }, whatsappApi: PROVIDER, ...settings }, server: { environment: SECRETS, transport, clock: { now }, ...more, ...(wrapStore ? { wrapStore } : {}) } });
  const { server, signIn } = world;
  const customers = createCustomerPages({ ...signIn, token: (tenant, who, own = {}) => signIn.token(tenant, who, { ...claims(), ...own, ...inToken() }) }, [SHOP], CUSTOMERS);
  const scope = tenantScope(SHOP);
  await server.modules.identity.issuers.put(scope, customers.issuer(SHOP) as never, demoStaff('platform:demo-operator', SHOP, ['platform:owner']));
  if (!off) await server.modules.whatsapp.settings.set(scope, REFS, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces: 0 });
  const tenant = (await server.modules.store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant as Tenant;
  const { kv } = server.modules.store.storage;

  const quiet = async (): Promise<void> => {
    for (const end = Date.now() + 60_000; ; await new Promise((resolve) => setTimeout(resolve, 20))) {
      const [items, busy] = [await kv.list(scope, 'server.whatsapp.inbox', { limit: 500 }), await kv.list(scope, 'server.whatsapp.busy', { limit: 500 })];
      if (busy.items.length === 0 && items.items.every(({ value }) => ['held', 'kept'].includes(String((value as JsonObject)['state'])))) break;
      assert.ok(Date.now() < end, `something is left: ${JSON.stringify(items.items)}`);
    }
    await simulator.settled();
  };
  const after = async (phone: SimulatedPhone, send_: () => Promise<{ readonly status: number }>): Promise<readonly Received[]> => {
    const before = phone.received.length;
    assert.equal((await send_()).status, 200);
    await quiet();
    return phone.received.slice(before);
  };
  const page: Lines['page'] = (path, call = {}) => send(server.address, host, path, call);
  const write: Lines['write'] = (phone, text, more) => {
    // Nobody writes in the second in which they read: the times of the provider have whole ones.
    ahead += 2000;
    return after(phone, () => phone.say(text, more));
  };
  const through: Lines['through'] = async (link, who, own = {}) => {
    const { pathname, search, searchParams } = new URL(link);
    const first = await page(`${pathname}${search}`);
    assert.equal(first.status, 200, first.text);
    const form = new URLSearchParams({ code: searchParams.get('code') ?? '', issuer: /name="issuer" value="([^"]*)"/.exec(first.text)?.[1] ?? '' });
    const begun = await page(pathname, { body: form.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `http://${host}` } });
    assert.equal(begun.status, 303, begun.text);
    const chosen = customers.chosen(new URLSearchParams([...new URL(String(begun.headers.location)).searchParams, ['who', who]]));
    const back = new URL(String(chosen.location));
    for (const [name, value] of Object.entries(own)) back.searchParams.set(name, value);
    return page(`${back.pathname}${back.search}`, { headers: { cookie: String(begun.headers['set-cookie']?.[0]).split(';', 1)[0] as string } });
  };
  const digitsOf: Lines['digitsOf'] = async (link, who) => {
    const last = await through(link, who);
    assert.equal(last.status, 200, last.text);
    return (/class="digits"[^>]*>([\d ]+)</.exec(last.text)?.[1] ?? '').replace(' ', '');
  };
  return {
    ...world, through, digitsOf, simulator, customers, quiet, now, page, sent, tenant,
    write,
    async enter(phone, who) {
      const link = (await write(phone, 'where is my order DS-20417')).at(-1)?.url;
      assert.ok(link, 'a link to sign in');
      assert.match(said(await write(phone, await digitsOf(link, who))), /You are signed in here/);
    },
    press: (phone, title, on) => after(phone, () => phone.tap(title, on)),
    lineOf: (number) => withTenant(tenant, () => server.modules.whatsapp.find(scope, number)),
    async later(ms) {
      ahead += ms;
      await server.modules.mode.refresh();
    },
  };
}
export { DEMO_TENANTS, HOUR };
