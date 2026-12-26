/** An empty tenant made by the operator, the two made-up systems at an address of their own, and two people who connect them. */
import { createServer, type IncomingMessage } from 'node:http';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { createDemoSystems } from '../lib/demo-systems.mjs';
import type { Ask } from '../lib/connect-journey.mjs';
import { PLATFORM, adminWorld, type AdminWorld } from './admin-helpers.js';

export const NEW = 'new-shop';
const RECORD = { displayName: 'New shop', mode: 'live', status: 'provisioning', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en', 'ar'], packIds: ['generic'], privacy: { anonymiseModelInput: true } };

export interface ConnectWorld extends AdminWorld {
  /** Where the systems are, such as `http://127.0.0.1:4000/systems`. */
  readonly systems: string;
  readonly changes: ReturnType<typeof createDemoSystems>['changes'];
  readonly arrivals: ReturnType<typeof createDemoSystems>['arrivals'];
  /** Every request that reached one of the systems. */
  readonly seen: string[];
  /** One member of staff at the admin API of the tenant. */
  person(who: string, tenant?: string): Ask;
  /** A signed-in customer of the tenant at the public API. */
  customer(id: string, tenant?: string): (path: string, body: unknown) => Promise<any>;
}

export async function demoSystems(t: TestContext): Promise<Pick<ConnectWorld, 'systems' | 'changes' | 'arrivals' | 'seen'>> {
  const systems = createDemoSystems();
  const seen: string[] = [];
  let base = '';
  const server = createServer((request: IncomingMessage, response) => {
    seen.push(`${request.method} ${request.url}`);
    void systems.answer(request, base).catch(() => undefined).then((reply) => response.writeHead(reply?.status ?? 404, { 'content-type': reply?.type ?? 'text/plain' }).end(reply?.text));
  });
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  return { systems: `${base}/systems`, changes: systems.changes, arrivals: systems.arrivals, seen };
}

export async function connectWorld(t: TestContext, options: Parameters<typeof adminWorld>[1] = {}): Promise<ConnectWorld> {
  const made = await demoSystems(t);
  const world = await adminWorld(t, { ...options, settings: { outbound: [{ origin: new URL(made.systems).origin, tenants: [NEW] }], ...options.settings } });
  const { ok, twoPeople, staff, signIn } = world;
  // All a tenant needs before its own people take over: a record, a host, and who its staff and its customers are.
  const at = `/platform/tenants/${NEW}`;
  const { version } = await ok(PLATFORM, 'demo-owner', at, { method: 'PUT', body: { tenant: RECORD, version: 0 } });
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/identity`, { change: 'assign-host', host: `${NEW}.localhost` });
  await twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/identity`, { change: 'set-issuer', config: staff.issuer(NEW) as unknown as JsonObject });
  await ok(PLATFORM, 'demo-owner', at, { method: 'PUT', body: { tenant: { ...RECORD, status: 'active' }, version } });
  await twoPeople(NEW, 'demo-admin', 'demo-admin-2', '/issuers/changes', { config: signIn.issuer(NEW) as unknown as JsonObject });
  return {
    ...world, ...made,
    person: (who, tenant = NEW) => (path, body, method) => ok(tenant, who, path, { ...(body === undefined ? {} : { body: body as JsonObject }), ...(method === undefined ? {} : { method }) }),
    customer: (id, tenant = NEW) => async (path, body) => {
      const answer = await world.call(tenant, path, { body, token: world.token(tenant, id) });
      if (answer.status !== 200) throw new Error(`${path}: ${answer.status} ${answer.text}`);
      return answer.json;
    },
  };
}
