/** A running server whose shop can be called, with a simulator in place of the provider and no network at all. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { figuresOf } from '@ameen/channels';
import { platformScope, tenantScope, withTenant, type Tenant } from '@ameen/kernel';
import type { ServerOptions } from '@ameen/server';
import { createCallSimulator, type CallSimulator, type Said, type SimulatedCall } from '../lib/call-simulator.mjs';
import { send } from '../lib/http-client.mjs';
import { adminWorld, type AdminWorld } from './admin-helpers.js';
import type { Heard, Talker } from './channel-scenario.js';

export const SHOP = 'demo-shop';
export const NUMBER = '97145550100';
export const CALLER = '971500000009';
export const SECRET = 'signing-secret-of-the-shop';
export const SETTINGS = { number: NUMBER, signatureSecretRef: 'env:demo-shop_SIGNS', minutesPerDay: 600 };
export const scope = tenantScope(SHOP);

export interface CallWorld extends AdminWorld {
  readonly simulator: CallSimulator;
  readonly tenant: Tenant;
  now(): number;
  later(ms: number): Promise<void>;
  /** A call whose caller has agreed, in the language of the key. */
  open(key?: string): Promise<SimulatedCall>;
  /** The digits the site shows to a customer who has signed in there. */
  digitsOf(who: string, claims?: object): Promise<string>;
  /** A call in which this customer has signed in. */
  signedIn(who: string, claims?: object): Promise<SimulatedCall>;
}
export interface CallOptions {
  readonly config?: Record<string, unknown>;
  readonly settings?: Record<string, unknown>;
  readonly wrapStore?: ServerOptions['wrapStore'];
  readonly tenants?: readonly any[];
  readonly off?: boolean;
  readonly minutesPerDay?: number;
}
export const said = (heard: readonly Said[]): string => heard.map(({ text }) => text).join('\n');

export async function callWorld(t: TestContext, { config = {}, settings = {}, wrapStore, tenants = [SHOP], off = false, minutesPerDay = 600 }: CallOptions = {}): Promise<CallWorld> {
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const claims = (): Record<string, number> => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 3600 });
  const world = await adminWorld(t, { config, claims, tenants, settings: { tenantSecretPrefixes: { env: '{tenant}_' }, ...settings }, server: { environment: { 'demo-shop_SIGNS': SECRET }, clock: { now }, ...(wrapStore ? { wrapStore } : {}) } });
  const { server } = world;
  const simulator = createCallSimulator({ secret: SECRET, number: NUMBER, now, ask: (path, body, headers) => send(server.address, `${SHOP}.localhost`, path, { body, headers }) });
  const tenant = (await server.modules.store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant as Tenant;
  if (!off) await withTenant(tenant, () => server.modules.calls.settings.set(scope, { ...SETTINGS, minutesPerDay }, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces: 0 }));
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
  return {
    ...world, simulator, tenant, now, open, digitsOf,
    async signedIn(who, more) {
      const call = await open();
      assert.match(said(await call.press(await digitsOf(who, more))), /You are signed in for this call/);
      return call;
    },
    async later(ms) {
      ahead += ms;
      await server.modules.mode.refresh();
    },
  };
}

/** A caller as the scenario of all channels has them. What is chosen is a key where there is a yes and a no. */
export function callTalker(world: CallWorld, call: SimulatedCall): Talker {
  /** The answer of the governed turn that was behind what was said last: the words of a card are held against it. */
  const heard = async (what: Promise<readonly Said[]>): Promise<Heard> => {
    const parts = [...(await what)];
    while (/Say “go on” to hear it/.test(parts.at(-1)?.text ?? '')) parts.push(...(await call.say('go on')));
    const text = said(parts);
    return { text, choices: /press 1 for yes, or 2 for no/.test(text) ? ['Confirm', 'Cancel'] : [] };
  };
  return {
    name: 'telephone', say: (text) => heard(call.say(text)), outcomes: (id) => world.outcomes(SHOP, id),
    choose: (label) => heard(call.press(label === 'Confirm' ? '1' : '2')),
  };
}
export { figuresOf };
