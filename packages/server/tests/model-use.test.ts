/** Whether documents and questions about them may go to a model: under the lowest ceiling there is, and only in the tenant's own flow. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, withTenant, type Tenant } from '@ameen/kernel';
import type { RuntimeMode } from '@ameen/agent-runtime';
import { mayCallModelOf } from '../src/model-use.js';

const SHOP = tenantScope('demo-shop');
const tenant = (over: Partial<Tenant> = {}): Tenant => ({
  id: 'demo-shop', displayName: 'x', mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [],
  privacy: { anonymiseModelInput: true }, createdAt: '2027-01-01T00:00:00.000Z', updatedAt: '2027-01-01T00:00:00.000Z', ...over,
} as Tenant);
const packs = (ceiling: unknown) => ({ section: async () => (ceiling === undefined ? undefined : { name: 'autonomy', version: 'v', content: { ceiling } }) }) as never;
const normal = async (): Promise<RuntimeMode> => 'normal';

test('the lowest of the ceilings of the tenant, its packs and its overlays decides', async () => {
  const may = (own: string, ceiling: unknown, mode = normal): Promise<boolean> => withTenant(tenant({ autonomyCeiling: own as never }), () => mayCallModelOf(packs(ceiling), mode)(SHOP));
  assert.deepEqual([await may('L3', 'L2'), await may('L1', 'L1')], [true, true]);
  assert.deepEqual([await may('L0', 'L3'), await may('L3', 'L0'), await may('L0', 'L0')], [false, false, false]);
  assert.deepEqual([await may('L3', undefined), await may('L3', 'high'), await may('L3', 7)], [false, false, false], 'a ceiling nobody can read allows nothing');
  assert.deepEqual([await may('L3', 'L3', async () => 'safe'), await may('L3', 'L3', async () => 'stopped' as RuntimeMode), await may('L3', 'L3', async () => Promise.reject(new Error('gone')))], [false, false, false]);
  assert.equal(await withTenant(tenant(), () => mayCallModelOf({ section: async () => Promise.reject(new Error('no packs')) } as never, normal)(SHOP)), false);
});

test('without a tenant\'s flow, or in that of another tenant, no model may be called', async () => {
  const may = mayCallModelOf(packs('L3'), normal);
  assert.equal(await may(SHOP), false);
  assert.equal(await withTenant(tenant({ id: 'demo-hotel' as never }), () => may(SHOP)), false);
  assert.equal(await withTenant(tenant(), () => may(SHOP)), true);
});
