/** The operator's configuration is the most a tenant can have. What a tenant sets takes away from it and adds nothing. */
import { ErrorCodes, type TenantId } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TenantModelSettings } from '../src/index.js';
import { ADMIN, HOTEL, SHOP, chat, configOf, json, refuses, tenantOf, world, type World } from './fakes.js';

const put = (w: World, settings: TenantModelSettings, ifVersion = 0) => w.as((scope) => w.gateway.settings.put(scope, settings, { by: ADMIN, ifVersion }));
const held = async (w: World): Promise<TenantModelSettings> => (await w.as((scope) => w.gateway.settings.get(scope))).settings;

test('a tenant that asks for everything gets what the operator gave it', async () => {
  const w = world({ config: configOf({ defaults: { allowedRoutes: ['small'], budgets: { daily: { tokens: 5000 } }, maxOutputTokens: 100, maxOutputBytes: 500, taskOutputTokens: { compose: 50 } } }) });
  await put(w, { allowedRoutes: '*', budgets: 'unlimited', maxOutputTokens: 1_000_000, maxOutputBytes: 1_000_000, taskOutputTokens: { compose: 9000 } });
  assert.deepEqual(await held(w), { allowedRoutes: ['small'], budgets: { daily: { tokens: 5000 } }, maxOutputTokens: 100, maxOutputBytes: 500, taskOutputTokens: { compose: 50 } });
  assert.equal((await w.ask()).route.modelRef, 'small');
  assert.equal(w.net.bodies()[0]?.['max_tokens'], 50);
  await put(w, { allowedRoutes: ['large'], budgets: 'unlimited' }, 1);
  await refuses(w.ask(), ErrorCodes.POLICY_DENIED, 'no_allowed_route');
  assert.equal(w.net.sent.length, 1);
});

test('of two limits the lower holds, period by period, for tokens and for cost', async () => {
  const w = world({ config: configOf({ defaults: { allowedRoutes: ['small', 'large'], budgets: { timeZone: 'Asia/Dubai', daily: { tokens: 1000, cost: '10' }, monthly: { cost: '9.5' } } } }) });
  const own = { allowedRoutes: ['large'], budgets: { daily: { tokens: 5000, cost: '2.50' }, monthly: { tokens: 70, cost: '10' } }, maxOutputTokens: 30 } as const;
  const { own: kept } = await put(w, own);
  assert.deepEqual(kept, own);
  assert.deepEqual(await held(w), { allowedRoutes: ['large'], budgets: { timeZone: 'Asia/Dubai', daily: { tokens: 1000, cost: '2.50' }, monthly: { tokens: 70, cost: '9.5' } }, maxOutputTokens: 30 });
});

test('a tenant can switch the cache off, and not on against the operator', async () => {
  const twice = async (operator: boolean | undefined, tenant: boolean | undefined): Promise<number> => {
    const w = world({ config: configOf({ cache: { ttlMs: 60_000, tasks: ['compose'] }, defaults: { allowedRoutes: '*', budgets: 'unlimited', ...(operator === undefined ? {} : { cache: operator }) } }) });
    if (tenant !== undefined) await put(w, { allowedRoutes: '*', budgets: 'unlimited', cache: tenant });
    await w.ask();
    await w.ask();
    return w.net.sent.length;
  };
  assert.deepEqual([await twice(false, true), await twice(true, false), await twice(true, undefined), await twice(undefined, true), await twice(undefined, undefined)], [2, 2, 1, 1, 2]);
});

test('a tenant cannot begin a new day by changing its time zone', async () => {
  const w = world({ config: configOf({ defaults: { allowedRoutes: '*', budgets: { daily: { tokens: 3000 } } } }), answer: () => json(chat('Hi', { prompt_tokens: 150, completion_tokens: 2000 })) });
  await w.ask();
  await refuses(put(w, { allowedRoutes: '*', budgets: { timeZone: 'Pacific/Kiritimati', daily: { tokens: 3000 } } }), ErrorCodes.VALIDATION_FAILED, 'invalid_settings');
  await refuses(w.ask(), ErrorCodes.BUDGET_EXHAUSTED);
});

test('the operator can give one tenant more, or less, than the others', async () => {
  const config = configOf({ defaults: { allowedRoutes: ['small'], budgets: { daily: { tokens: 5000 } } }, tenants: { [HOTEL]: { allowedRoutes: '*', budgets: 'unlimited' } } });
  const w = world({ config });
  assert.equal((await w.ask()).route.modelRef, 'small');
  assert.equal((await w.ask({}, tenantOf(HOTEL))).route.modelRef, 'large');
  assert.equal((await w.ask({}, tenantOf('constructor' as TenantId))).route.modelRef, 'small', 'an id is only ever a name');
  assert.throws(() => configOf({ tenants: { [SHOP]: { allowedRoutes: ['none-such'], budgets: 'unlimited' } } }), /tenants\.demo-shop\.allowedRoutes/);
});
