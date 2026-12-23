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
  bindTenantContext,
  bindTenantIterable,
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

test('a scope captured outside a flow cannot be used inside another tenant’s flow', () => {
  const scopeB = tenantScope('demo-hotel');
  const scopeA = tenantScope('demo-shop');
  const platform = platformScope();
  withTenant(tenant('demo-shop'), () => {
    assert.equal(codeOf(() => tenantIdOf(scopeB)), 'tenant_scope_violation');
    assert.equal(codeOf(() => assertPlatformScope(platform)), 'tenant_scope_violation');
    // The flow's own tenant is fine, whether the scope came from the context or was made earlier.
    assert.equal(tenantIdOf(scopeA), 'demo-shop');
    assert.equal(tenantIdOf(currentTenantScope()), 'demo-shop');
  });
  // Outside any flow the platform cases stay expressible: resolve a tenant, lease for any tenant, then enter each flow.
  assertPlatformScope(platform);
  assert.equal(tenantIdOf(scopeB), 'demo-hotel');
  for (const id of ['demo-shop', 'demo-hotel']) {
    const scope = tenantScope(id);
    assert.equal(withTenant(tenant(id), () => tenantIdOf(scope)), id);
  }
});

test('the tenant snapshot is deep: changing the original mid-flow changes nothing inside', async () => {
  const original = { ...tenant('demo-shop'), residency: { restrict: true, home: 'region-a', allowed: ['region-b'] } };
  await withTenant(original, async () => {
    original.residency.restrict = false;
    original.residency.allowed.push('region-z');
    (original as { mode: string }).mode = 'live';
    await delay(1);
    const seen = currentTenant();
    assert.deepEqual(seen.residency, { restrict: true, home: 'region-a', allowed: ['region-b'] });
    assert.equal(seen.mode, 'demo');
    assert.ok(Object.isFrozen(seen.residency) && Object.isFrozen(seen.residency.allowed) && Object.isFrozen(seen.privacy));
    assert.throws(() => (seen.residency.allowed as string[]).push('region-y'), TypeError);
  });
});

async function* tenantsSeen(steps: number): AsyncGenerator<string> {
  for (let step = 0; step < steps; step += 1) {
    await delay(1);
    yield tryCurrentTenantContext()?.tenant.id ?? 'none';
  }
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const seen: string[] = [];
  for await (const value of iterable) seen.push(value);
  return seen;
}

test('an unbound async iterator runs in its consumer’s context: this is why ports must bind', async () => {
  const unbound = withTenant(tenant('demo-shop'), () => tenantsSeen(2));
  assert.deepEqual(await collect(unbound), ['none', 'none']);
  const crossed = withTenant(tenant('demo-shop'), () => tenantsSeen(2));
  assert.deepEqual(await withTenant(tenant('demo-hotel'), () => collect(crossed)), ['demo-hotel', 'demo-hotel']);
});

test('a bound async iterable keeps the tenant it was created for, whoever consumes it', async () => {
  const make = (): AsyncIterable<string> => withTenant(tenant('demo-shop'), () => bindTenantIterable(tenantsSeen(3)));
  assert.deepEqual(await collect(make()), ['demo-shop', 'demo-shop', 'demo-shop']);
  const consumer: string[] = [];
  const stream = make();
  const insideOther = await withTenant(tenant('demo-hotel'), async () => {
    const seen: string[] = [];
    for await (const value of stream) {
      seen.push(value);
      consumer.push(currentTenant().id);
    }
    return seen;
  });
  assert.deepEqual(insideOther, ['demo-shop', 'demo-shop', 'demo-shop']);
  assert.deepEqual(consumer, ['demo-hotel', 'demo-hotel', 'demo-hotel']);
  // Bound where there is no tenant: it stays without one, even when consumed inside a flow.
  const platformStream = bindTenantIterable(tenantsSeen(2));
  assert.deepEqual(await withTenant(tenant('demo-hotel'), () => collect(platformStream)), ['none', 'none']);
});

test('a bound iterable passes early exit and errors through, in the creator’s context', async () => {
  const events: string[] = [];
  async function* source(): AsyncGenerator<number> {
    try {
      yield 1;
      yield 2;
    } finally {
      events.push(`closed for ${tryCurrentTenantContext()?.tenant.id ?? 'none'}`);
    }
  }
  const bound = withTenant(tenant('demo-shop'), () => bindTenantIterable(source()));
  await withTenant(tenant('demo-hotel'), async () => {
    for await (const value of bound) {
      events.push(`got ${value}`);
      break;
    }
  });
  assert.deepEqual(events, ['got 1', 'closed for demo-shop']);
  async function* failing(): AsyncGenerator<number> {
    yield 1;
    throw new Error(`failed for ${currentTenant().id}`);
  }
  const willFail = withTenant(tenant('demo-shop'), () => bindTenantIterable(failing()));
  await assert.rejects(withTenant(tenant('demo-hotel'), async () => { for await (const value of willFail) void value; }), /failed for demo-shop/);
});

test('a bound callback runs for the tenant it was created for', async () => {
  const listener = withTenant(tenant('demo-shop'), () => bindTenantContext((suffix: string) => `${currentTenant().id}${suffix}`));
  assert.equal(listener('!'), 'demo-shop!');
  assert.equal(withTenant(tenant('demo-hotel'), () => listener('?')), 'demo-shop?');
  const late = await new Promise<string>((resolve) => setTimeout(() => resolve(listener('.')), 1));
  assert.equal(late, 'demo-shop.');
  const platformCallback = bindTenantContext(() => tryCurrentTenantContext()?.tenant.id ?? 'none');
  assert.equal(withTenant(tenant('demo-hotel'), () => platformCallback()), 'none');
});
