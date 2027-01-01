/** A platform on which anybody can sign up: its letters in a directory, a clock in the hand, and everything that is kept in one text. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { platformScope, tenantScope, type JsonObject, type TenantScope } from '@ameen/kernel';
import type { ServerOptions } from '@ameen/server';
import type { StoreAdapter } from '@ameen/store';
import { send, type Answer } from '../lib/http-client.mjs';
import { reservedScope } from '../../packages/server/src/platform-log.js';
import { PLATFORM, adminWorld, watched, type AdminWorld } from './admin-helpers.js';
import { addPlan } from './usage-kit.js';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const SIGN_UP_HOST = 'try.localhost';
export const TRIALS = 'trials.localhost';
export const ADDRESS = 'visitor.one@visitors.example';
/** What a trial may use: enough to look around, and then nothing more. */
export const TRIAL_PLAN: JsonObject = { id: 'looking-around', title: { en: 'Looking around', ar: 'جولة' }, edition: 'cloud', currency: 'XTS', fee: '0', features: [], measures: { turns: { included: 200, above: 'stop' } } };

export interface Letter {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}
export interface TrialWorld extends AdminWorld {
  readonly trials: AdminWorld['server']['modules']['controlPlane']['trials'];
  now(): number;
  /** Time goes by as it does where servers run: the time that is believed goes with it. `quiet`: no server kept it. */
  later(ms: number, quiet?: boolean): Promise<void>;
  /** All that were written, oldest first. */
  letters(): Promise<readonly Letter[]>;
  /** The code in the last letter. */
  code(): Promise<string>;
  /** What the page says to an address. */
  signsUp(address?: string, more?: { readonly pack?: string; readonly locale?: string; readonly network?: string; readonly browser?: string }): Promise<string>;
  /** From the address to the trial in service. Gives its id. */
  trial(address?: string, more?: { readonly pack?: string; readonly locale?: string }): Promise<string>;
  openSignUp(plan?: JsonObject): Promise<void>;
  /** Everything a tenant, or the platform, has in the store, as one text. */
  kept(where?: string): Promise<string>;
  /** Everything that is kept of trials beside the switch and the counters. */
  left(): Promise<{ readonly records: number; readonly places: number; readonly addresses: number; readonly tenants: readonly string[] }>;
}

export async function trialWorld(t: TestContext, { signUp = {}, open = true, config = {}, server = {}, settings = {} }: { readonly signUp?: Record<string, unknown>; readonly open?: boolean; readonly config?: Record<string, unknown>; readonly server?: Partial<ServerOptions>; readonly settings?: Record<string, unknown> } = {}): Promise<TrialWorld> {
  const directory = await mkdtemp(join(tmpdir(), 'ameen-letters-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const world = await adminWorld(t, {
    tenants: [], config, claims: () => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 3600 }),
    settings: { signUp: { host: SIGN_UP_HOST, trials: TRIALS, packs: ['generic', 'bank', 'hospitality'], mail: { directory }, perNetwork: 1000, ...signUp }, ...settings }, server: { clock: { now }, ...server },
  });
  const { store, controlPlane: { trials } } = world.server.modules;
  const home = reservedScope(platformScope());
  const letters = async (): Promise<readonly Letter[]> => {
    await trials.settled();
    return Promise.all((await readdir(directory)).filter((name) => name.endsWith('.txt')).sort().map(async (name) => {
      const [, to = '', subject = '', text = ''] = /^To: (.*)\nSubject: (.*)\n\n([^]*)$/.exec(await readFile(join(directory, name), 'utf8')) ?? [];
      return { to, subject, text };
    }));
  };
  const code = async (): Promise<string> => /\?code=([\w-]+)/.exec((await letters()).at(-1)?.text ?? '')?.[1] ?? 'none';
  const made: TrialWorld = {
    ...world, trials, now, letters, code,
    async later(ms, quiet = false) {
      ahead += ms;
      if (quiet) return;
      const { documents } = store.storage;
      await documents.put(home, 'control.metering', 'time', { kind: 'time', time: new Date(now() - MINUTE).toISOString() });
    },
    signsUp: async (address = ADDRESS, { pack = 'bank', locale = 'en', network = '203.0.113.7', browser = 'browser-one' } = {}) => trials.ask({ address, pack, locale, network, browser }).finally(() => trials.settled()),
    async trial(address = ADDRESS, more = {}) {
      await made.signsUp(address, more);
      const opened = await trials.open(await code(), 'browser-one');
      if (opened.is !== 'open') throw new Error(`no trial: ${opened.is}`);
      return opened.id;
    },
    async openSignUp(plan = TRIAL_PLAN) {
      const version = await addPlan(world, plan);
      await world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', '/platform/trials/sign-up', { plan: plan['id'] as string, version });
    },
    kept: async (where = PLATFORM) => everythingOf(store.storage, tenantScope(where)),
    async left() {
      const { documents, kv } = store.storage;
      const places = (await documents.get<JsonObject>(home, 'control.trials.state', 'places'))?.value['names'] ?? {};
      return {
        records: (await documents.query(home, 'control.trials')).items.length, places: Object.keys(places as object).length, addresses: (await kv.list(home, 'control.trials.addresses')).items.length,
        tenants: (await store.platform.tenants.list(platformScope())).items.map(({ id }) => String(id)).filter((id) => id !== PLATFORM),
      };
    },
  };
  if (open) await made.openSignUp();
  return made;
}

async function everythingOf(storage: TrialWorld['server']['modules']['store']['storage'], scope: TenantScope): Promise<string> {
  const found: unknown[] = [];
  for (const name of (await storage.holdings.list(scope, 'kv')).items) found.push(name, (await storage.kv.list(scope, name, { limit: 1000 })).items);
  for (const name of (await storage.holdings.list(scope, 'documents')).items) found.push(name, (await storage.documents.query(scope, name, { limit: 1000 })).items);
  for (const name of (await storage.holdings.list(scope, 'events')).items) found.push(name, await storage.events.read(scope, name, { limit: 1000 }));
  return JSON.stringify(found);
}

const WRITES = /\.(put|set|delete|increment|append|erase)$/;
/**
 * A store that goes away at a write of one piece of work, before it or after it, and comes back when
 * that is over. Only the writes of `during` count: a server writes other things meanwhile.
 */
export function stoppingStore() {
  const work = new AsyncLocalStorage<{ left: number; how: 'before' | 'after'; stopped: boolean; meanwhile?: () => Promise<unknown> }>();
  // Another server is in nobody's flow, wherever this one is at that moment.
  const outside = AsyncLocalStorage.snapshot();
  const wrapStore = (store: StoreAdapter): StoreAdapter => watched(async (call, args) => {
    const now = work.getStore();
    if (!now || !WRITES.test(call)) return undefined;
    if (now.stopped) throw new Error('the store is away');
    // While one writes to a ledger every other waits for its turn there: nobody can come between.
    if (now.meanwhile && (call.startsWith('events.') || args[1] === 'trust.state')) return undefined;
    now.left -= 1;
    if (now.left >= 0) return undefined;
    if (now.meanwhile) {
      const other = now.meanwhile;
      delete now.meanwhile;
      now.left = Infinity;
      await outside(other);
      return undefined;
    }
    now.stopped = true;
    if (now.how === 'after') {
      const [part = '', method = ''] = call.split('.');
      const parts = { ...store.storage, ...store.platform } as unknown as Record<string, Record<string, (...given: unknown[]) => Promise<unknown>>>;
      await parts[part]?.[method]?.(...args as unknown[]);
    }
    throw new Error('the store is away');
  })(store);
  return {
    wrapStore,
    /** Says whether the write was reached. */
    async during(at: number, how: 'before' | 'after', run: () => Promise<unknown>): Promise<boolean> {
      const now = { left: at, how, stopped: false };
      await work.run(now, run).catch(() => undefined);
      return now.stopped;
    },
    /** Something else happens at a write, from its beginning to its end. Says whether the write was reached. */
    async meanwhile(at: number, other: () => Promise<unknown>, run: () => Promise<unknown>): Promise<boolean> {
      const now: { left: number; how: 'before'; stopped: boolean; meanwhile?: () => Promise<unknown> } = { left: at, how: 'before', stopped: false, meanwhile: other };
      await work.run(now, run);
      return now.meanwhile === undefined;
    },
  };
}

/** Somebody with a browser: it keeps the cookies of each host, follows where it is sent, and says where a form comes from. */
export interface Visitor {
  go(host: string, path: string): Promise<Answer>;
  /** A form as the page would send it. */
  press(host: string, path: string, form: Readonly<Record<string, string>>, headers?: Record<string, string>): Promise<Answer>;
  api(host: string, path: string, one?: { readonly body?: JsonObject; readonly method?: string; readonly headers?: Record<string, string> }): Promise<Answer>;
  cookie(host: string): string | undefined;
  keep(host: string, cookie: string): void;
}
export function visitorOf({ server }: Pick<AdminWorld, 'server'>, localAddress?: string): Visitor {
  const jar = new Map<string, string>();
  const call = async (host: string, path: string, more: { body?: string; method?: string; headers?: Record<string, string> }): Promise<Answer> => {
    const cookie = jar.get(host);
    const answer = await send(server.address, host, path, { ...more, headers: { ...(cookie ? { cookie } : {}), ...more.headers }, ...(localAddress === undefined ? {} : { localAddress }) });
    for (const one of answer.headers['set-cookie'] ?? []) {
      const pair = one.split(';', 1)[0] ?? '';
      jar.set(host, pair.endsWith('=') ? '' : pair);
    }
    return answer;
  };
  return {
    go: (host, path) => call(host, path, {}),
    press: (host, path, form, headers = {}) => call(host, path, { method: 'POST', body: new URLSearchParams(form).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'null', 'sec-fetch-site': 'same-origin', ...headers } }),
    api: (host, path, { body, method, headers = {} } = {}) => call(host, path, { ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(method === undefined ? {} : { method }), headers: { 'x-ameen-console': '1', origin: `http://${host}`, ...headers } }),
    cookie: (host) => jar.get(host),
    keep: (host, cookie) => void jar.set(host, cookie),
  };
}
export interface Inside {
  readonly visitor: Visitor;
  readonly id: string;
  readonly host: string;
}
/** All of the way over HTTP, from the page to the trial. Nobody of the operator's does anything in it. */
export async function comesIn(world: TrialWorld, { address = ADDRESS, pack = 'bank', lang = 'en' } = {}): Promise<Inside> {
  const visitor = visitorOf(world);
  const asked = await visitor.press(SIGN_UP_HOST, '/sign-up', { address, pack, lang });
  if (asked.status !== 200) throw new Error(`the page answered ${asked.status}: ${asked.text}`);
  const link = new URL(/^http:\S+$/m.exec((await world.letters()).at(-1)?.text ?? '')?.[0] ?? '');
  await visitor.go(link.host, `${link.pathname}${link.search}`);
  const opened = await visitor.press(SIGN_UP_HOST, '/sign-up/open', { code: link.searchParams.get('code') ?? '', lang });
  if (opened.status !== 303) throw new Error(`the link answered ${opened.status}: ${opened.text}`);
  const to = new URL(String(opened.headers.location));
  const entered = await visitor.go(to.host, `${to.pathname}${to.search}`);
  if (entered.status !== 200) throw new Error(`the trial answered ${entered.status}: ${entered.text}`);
  return { visitor, host: to.host, id: to.host.split('.', 1)[0] as string };
}
/** The word the chat page is given. */
export const chatWord = async ({ visitor, host }: Inside): Promise<string> => String((await visitor.api(host, '/trial/token', { method: 'POST' })).json?.token);
