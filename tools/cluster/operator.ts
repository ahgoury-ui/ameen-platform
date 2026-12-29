/** The operator's own process beside the release: on the same database, with the same keys, and no customer is served by it. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { platformScope, tenantScope } from '@ameen/kernel';
import { startServer, type PlatformServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { connectDemoTenant, seedDemoTenant } from '../lib/demo.mjs';
import { ROOT } from '../tests/server-helpers.js';
import { TENANT } from './load.js';
import type { World } from './world.js';

export type Operator = <T>(does: (server: PlatformServer) => Promise<T>) => Promise<T>;

/** `database`: the address of the database for this machine. The secrets are the files in the folder of the world: the key the keys of the tenants are sealed under is the one the cluster has, or neither would open what the other wrote. */
export function operatorOf(world: World, database: string): Operator {
  const [settingsPath, routesPath] = [join(world.folder, 'settings.json'), join(world.folder, 'routes.json')];
  writeFileSync(settingsPath, JSON.stringify(world.settings));
  writeFileSync(routesPath, JSON.stringify(world.routes));
  return async (does) => {
    const server = await startServer({
      config: { environment: 'test', role: 'edge', store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, secrets: { directory: world.folder }, trust: { signingKeyRef: 'file:signing-key' }, keys: { wrappingKeyRef: 'file:wrapping-key' }, model: { provider: 'own', routesPath }, packs: { directory: join(ROOT, 'packs') }, server: { port: 0, settingsPath } },
      hooks: PACK_HOOKS, environment: { DATABASE_URL: database }, log: () => undefined,
    });
    return does(server).finally(() => server.stop());
  };
}

/** One tenant is live from now on, with a system of its own that counts what it is asked for. */
export const goLive = (operator: Operator, { site, shop }: World): Promise<void> => operator(async ({ modules }) => {
  const { tenant } = await modules.store.platform.tenants.get(platformScope(), tenantScope(TENANT).tenantId) ?? {};
  assert.ok(tenant);
  await modules.store.platform.tenants.put(platformScope(), { ...tenant, mode: 'live' });
  const people = await seedDemoTenant(modules, { tenant: TENANT, pack: 'generic', signIn: site.signIn });
  await connectDemoTenant(modules, { tenant: TENANT, pack: 'generic', location: shop.url, people });
});
