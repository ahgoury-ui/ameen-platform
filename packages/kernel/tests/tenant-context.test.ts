import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  PlatformError,
  PlatformScope,
  TenantScope,
  currentTenant,
  currentTenantContext,
  currentTenantScope,
  parseTenantId,
  platformScope,
  tenantIdOf,
  tenantScope,
  tryCurrentTenantContext,
  withTenant,
  assertPlatformScope,
  type Tenant,
} from '../src/index.js';

function tenant(id: string): Tenant {
  return {
    id: parseTenantId(id),
    displayName: id,
    mode: 'demo',
    status: 'active',
    residency: { restrict: false, home: 'local', allowed: [] },
    autonomyCeiling: 'L2',
    defaultLocale: 'en',
    locales: ['en'],
    packIds: [],
    privacy: { anonymiseModelInput: false },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PlatformError) return error.code;
    throw error;
  }
  return 'no error';
}

test('reading the tenant context outside withTenant fails closed', () => {
  assert.equal(codeOf(() => currentTenantContext()), 'tenant_missing');
  assert.equal(codeOf(() => currentTenant()), 'tenant_missing');
  assert.equal(codeOf(() => currentTenantScope()), 'tenant_missing');
  assert.equal(tryCurrentTenantContext(), undefined);
});

test('withTenant exposes the tenant and its scope, and clears them afterwards', async () => {
  const result = await withTenant(tenant('demo-shop'), async () => {
    await delay(1);
    assert.equal(currentTenant().id, 'demo-shop');
    assert.equal(currentTenantScope().tenantId, 'demo-shop');
    assert.ok(Object.isFrozen(currentTenant()));
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(tryCurrentTenantContext(), undefined);
});

test('concurrent flows never see each other’s tenant', async () => {
  const ids = Array.from({ length: 40 }, (_, index) => `tenant-${index}`);
  const seen = await Promise.all(
    ids.map((id, index) =>
      withTenant(tenant(id), async () => {
        const observed: string[] = [];
        for (let step = 0; step < 5; step += 1) {
          await delay((index * 7 + step * 3) % 5);
          observed.push(currentTenantScope().tenantId);
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        observed.push(currentTenant().id);
        return observed;
      }),
    ),
  );
  seen.forEach((observed, index) => assert.deepEqual(new Set(observed), new Set([ids[index]])));
});

test('nesting the same tenant is allowed; a different tenant is refused', () => {
  withTenant(tenant('demo-shop'), () => {
    assert.equal(withTenant(tenant('demo-shop'), () => currentTenant().id), 'demo-shop');
    assert.equal(codeOf(() => withTenant(tenant('demo-hotel'), () => 'ran')), 'tenant_scope_violation');
    assert.equal(currentTenant().id, 'demo-shop');
  });
});

test('withTenant refuses a malformed tenant id', () => {
  const bad = { ...tenant('demo-shop'), id: 'Demo Shop' as never };
  assert.equal(codeOf(() => withTenant(bad, () => 'ran')), 'validation_failed');
});

test('tenant ids are validated', () => {
  assert.equal(parseTenantId('demo-shop'), 'demo-shop');
  for (const bad of ['', 'A', 'a b', 'a/b', '../x', '-a', 'a'.repeat(64), 'a:b', 'a*', 42, null, undefined]) {
    assert.equal(codeOf(() => parseTenantId(bad as string)), 'validation_failed', String(bad));
  }
});

test('a scope can be minted for a valid id outside any context', () => {
  const scope = tenantScope('demo-shop');
  assert.ok(scope instanceof TenantScope);
  assert.equal(scope.tenantId, 'demo-shop');
  assert.equal(tenantIdOf(scope), 'demo-shop');
  assert.equal(codeOf(() => tenantScope('NOT VALID')), 'validation_failed');
});

test('inside a tenant flow only that tenant’s scope can be minted, and never the platform scope', () => {
  withTenant(tenant('demo-shop'), () => {
    assert.equal(tenantScope('demo-shop').tenantId, 'demo-shop');
    assert.equal(codeOf(() => tenantScope('demo-hotel')), 'tenant_scope_violation');
    assert.equal(codeOf(() => platformScope()), 'tenant_scope_violation');
  });
  assert.ok(platformScope() instanceof PlatformScope);
});

test('a forged scope is refused at run time', () => {
  const forged = { tenantId: 'demo-shop' } as unknown as TenantScope;
  assert.equal(codeOf(() => tenantIdOf(forged)), 'tenant_scope_violation');
  const copied = Object.create(TenantScope.prototype) as TenantScope;
  assert.equal(codeOf(() => tenantIdOf(copied)), 'tenant_scope_violation');
  assert.equal(codeOf(() => assertPlatformScope({} as PlatformScope)), 'tenant_scope_violation');
  assert.equal(codeOf(() => assertPlatformScope(tenantScope('demo-shop') as unknown as PlatformScope)), 'tenant_scope_violation');
  assertPlatformScope(platformScope());
  assert.throws(() => new (TenantScope as unknown as new (id: string) => TenantScope)('demo-shop'));
});

test('a scope does not serialise into something that could be replayed as a scope', () => {
  const scope = tenantScope('demo-shop');
  const revived = JSON.parse(JSON.stringify(scope)) as TenantScope;
  assert.equal(codeOf(() => tenantIdOf(revived)), 'tenant_scope_violation');
});
