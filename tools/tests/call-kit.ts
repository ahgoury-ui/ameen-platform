/** A running server whose shop can be called, with a simulator in place of the provider and no network at all. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { callWords, figuresOf } from '@ameen/channels';
import { cryptoRegistry, platformScope, tenantScope, withTenant, type Tenant } from '@ameen/kernel';
import { startServer, type ServerOptions } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { telnyxForm, telnyxKeys } from '../lib/call-simulator-telnyx.mjs';
import { createCallSimulator, type CallSimulator, type Said, type SimulatedCall } from '../lib/call-simulator.mjs';
import { send } from '../lib/http-client.mjs';
import { adminWorld, watched, type AdminWorld } from './admin-helpers.js';
import type { Heard, Talker } from './channel-scenario.js';
import { ROOT } from './server-helpers.js';

export const SHOP = 'demo-shop';
export const NUMBER = '97145550100';
export const CALLER = '971500000009';
export const SECRET = 'signing-secret-of-the-shop';
export const SETTINGS = { number: NUMBER, signatureSecretRef: 'env:demo-shop_SIGNS', minutesPerDay: 600 };
/** The providers of lines there are, by the form in which each asks. */
export type LineForm = 'vonage' | 'telnyx';
export const scope = tenantScope(SHOP);
/** For a test of what holds for a minute or a day: no such window ends while it runs. */
export const NOON = Date.UTC(2027, 0, 10, 12);

export interface CallWorld extends AdminWorld {
  readonly form: LineForm;
  /** What is set for the line of this world. */
  readonly settings: object;
  readonly simulator: CallSimulator;
  readonly tenant: Tenant;
  now(): number;
  /** Everything that was ever written to the store, as it was given to it. `beside`: without what this namespace of keys had. */
  stored(beside?: string): string;
  later(ms: number): Promise<void>;
  /** A call whose caller has agreed, in the language of the key. */
  open(key?: string): Promise<SimulatedCall>;
  turnTo(server: 0 | 1): void;
  /** The written answer of the last turn, which a caller never sees. */
  written(): string;
  /** The digits the site shows to a customer who has signed in there. */
  digitsOf(who: string, claims?: object): Promise<string>;
  /** Chooses to sign in, and keys these digits. */
  keyIn(call: SimulatedCall, digits: string): Promise<readonly Said[]>;
  /** A call in which this customer has signed in. */
  signedIn(who: string, claims?: object): Promise<SimulatedCall>;
}
export interface CallOptions {
  /** Vonage's without it. */
  readonly form?: LineForm;
  readonly config?: Record<string, unknown>;
  readonly settings?: Record<string, unknown>;
  readonly wrapStore?: ServerOptions['wrapStore'];
  readonly tenants?: readonly any[];
  readonly off?: boolean;
  readonly minutesPerDay?: number;
  /** Called before the platform is asked, each time. */
  readonly onAsk?: (path: string) => void | Promise<void>;
  readonly environment?: Record<string, string>;
  readonly fetcher?: ServerOptions['fetcher'];
  /** The time at which the clock stands. It goes on only by `later`. Without it the clock is that of the machine. */
  readonly held?: number;
  /** A second server on the same store. `turnTo` says which one the provider reaches. */
  readonly two?: boolean;
}
/** What is answered when there is nothing to do: one provider takes an empty answer for a failure. */
export const NOTHING: Readonly<Record<LineForm, number>> = { vonage: 204, telnyx: 200 };
/** How long the next key is waited for where nobody copies digits. Telnyx has one number for that and for the first word. */
export const KEY_SECONDS: Readonly<Record<LineForm, number>> = { vonage: 3, telnyx: 5 };
export const said = (heard: readonly Said[]): string => heard.map(({ text }) => text).join('\n');

type LineTest = (name: string, run: (t: TestContext, world: typeof callWorld, form: LineForm) => Promise<void>) => void;

/**
 * One test for each provider of lines there is. The world it is given is of that one. `start` is
 * written in the file of the tests: a test is recorded under the file it is started in, and there
 * the threat model looks for it.
 */
export function eachLine(start: (name: string, run: (t: TestContext) => Promise<void>) => void): LineTest {
  return (name, run) => {
    start(name, (t) => run(t, callWorld, 'vonage'));
    start(`${name} (Telnyx)`, (t) => run(t, (context, options) => callWorld(context, { ...options, form: 'telnyx' }), 'telnyx'));
  };
}

export async function callWorld(t: TestContext, { config = {}, settings = {}, wrapStore, tenants = [SHOP], off = false, minutesPerDay = 600, onAsk, environment: more = {}, fetcher, held, two = false, form = 'vonage' }: CallOptions = {}): Promise<CallWorld> {
  let ahead = 0;
  const now = (): number => (held ?? Date.now()) + ahead;
  const claims = (): Record<string, number> => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 3600 });
  // Two servers share a store in a file: one in memory belongs to its process.
  let written = '';
  const kept: string[] = [];
  const directory = two ? mkdtempSync(join(tmpdir(), 'ameen-calls-')) : '';
  // Two servers of one deployment have one signing key.
  const SIGNING_KEY = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  const environment = { 'demo-shop_SIGNS': SECRET, ...(two ? { SIGNING_KEY } : {}), ...more };
  const whole = { ...config, ...(two ? { trust: { signingKeyRef: 'env:SIGNING_KEY' }, store: { kind: 'sqlite', path: join(directory, 'store.db') } } : {}) };
  const every = { tenantSecretPrefixes: { env: '{tenant}_' }, ...settings };
  const world = await adminWorld(t, { config: whole, claims, tenants, settings: every, server: { environment, ...(fetcher ? { fetcher } : {}), clock: { now }, wrapStore: (store) => {
    const inner = wrapStore?.(store) ?? store;
    return watched((call, args) => {
      if (/\.(set|put|append|enqueue)$/.test(call)) kept.push(JSON.stringify(args.slice(1)));
      if (call === 'kv.set' && args[1] === 'runtime.results' && args[3]?.response) written = String(args[3].response.text);
    })(inner);
  } } });
  const { server } = world;
  const servers = [server];
  if (two) {
    const other = await startServer({ config: { environment: 'test', packs: { directory: join(ROOT, 'packs') }, ...whole, server: { port: 0, shutdownGraceMs: 5000 } }, settings: every, environment, hooks: PACK_HOOKS, log: () => undefined, clock: { now } });
    t.after(async () => {
      await Promise.all(servers.map((one) => one.stop()));
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    servers.push(other);
  }
  let reached = server;
  const keys = form === 'telnyx' ? telnyxKeys() : undefined;
  // What the guide gives the owner to put there for when nobody can be reached.
  const simulator = createCallSimulator({ secret: keys?.secret ?? SECRET, number: NUMBER, now, ...(keys ? { form: telnyxForm({ failover: callWords('cut', 'en') }) } : {}), ask: async (path, body, headers) => {
    await onAsk?.(path);
    return send(reached.address, `${SHOP}.localhost`, path, { body, headers });
  } });
  const own = keys ? { provider: 'telnyx', number: NUMBER, publicKey: keys.publicKey, minutesPerDay } : { ...SETTINGS, minutesPerDay };
  const tenant = (await server.modules.store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant as Tenant;
  if (!off) await withTenant(tenant, () => server.modules.calls.settings.set(scope, own, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces: 0 }));
  const open: CallWorld['open'] = async (key = '1') => {
    const call = simulator.call(CALLER);
    assert.ok((await call.dial()).length > 0);
    await call.press(key);
    return call;
  };
  const digitsOf: CallWorld['digitsOf'] = async (who, more = {}) => {
    const { status, json, text } = await world.call(SHOP, '/v1/calls/code', { body: {}, token: world.signIn.token(SHOP, who, { ...claims(), ...more }) });
    assert.equal(status, 200, text);
    return json.digits as string;
  };
  const keyIn: CallWorld['keyIn'] = async (call, digits) => {
    assert.match(said(await call.press('9')), /It shows 8 digits/);
    return call.press(digits);
  };
  return {
    ...world, form, settings: own, keyIn, stored: (beside) => kept.filter((one) => beside === undefined || !one.startsWith(`["${beside}"`)).join('\n'), written: () => written, simulator, tenant, now, open, digitsOf, turnTo: (at) => void (reached = servers[at] ?? server),
    async signedIn(who, more) {
      const call = await open();
      assert.match(said(await keyIn(call, await digitsOf(who, more))), /You are signed in for this call/);
      return call;
    },
    async later(ms) {
      ahead += ms;
      for (const one of servers) await one.modules.mode.refresh();
    },
  };
}

/** A caller as the scenario of all channels has them. What is chosen is a key where there is a yes and a no. */
export function callTalker(world: CallWorld, call: SimulatedCall): Talker {
  /** The words are those of the written answer. Every figure of it has to have been said, spoken as it is. */
  const heard = async (what: Promise<readonly Said[]>): Promise<Heard> => {
    const parts = [...(await what)];
    while (/Say “go on” to hear it/.test(parts.at(-1)?.text ?? '')) parts.push(...(await call.say('go on')));
    const spoken = said(parts);
    for (const figure of figuresOf(world.written())) assert.ok(figuresOf(spoken).includes(figure), `${figure} is spoken: ${spoken}`);
    return { text: world.written(), choices: /press 1 for yes, or 2 for no/.test(spoken) ? ['Confirm', 'Cancel'] : [] };
  };
  /** Where the certainty is a mean no spoken yes counts: the caller hears to press a key, and does. */
  const say = async (text: string): Promise<Heard> => {
    const answer = await heard(call.say(text));
    if (world.form === 'vonage' || text !== 'yes' || answer.choices.length === 0) return answer;
    assert.match(answer.text, /did not hear a clear answer/);
    return heard(call.press('1'));
  };
  return {
    name: 'telephone', say, outcomes: (id) => world.outcomes(SHOP, id),
    choose: (label) => heard(call.press(label === 'Confirm' ? '1' : '2')),
  };
}
