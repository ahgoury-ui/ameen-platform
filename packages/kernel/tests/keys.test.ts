import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, createLocalKeyService, cryptoRegistry, memoryKeyVault, platformScope, tenantScope } from '../src/index.js';

const [a, b, root] = [tenantScope('tenant-a'), tenantScope('tenant-b'), platformScope()];
const use = { purpose: 'data', keyId: 'data-1' };
const code = (expected: string) => (error: unknown): boolean => error instanceof PlatformError && error.code === expected;

test('a wrapped key opens for its tenant, purpose and id, and for nothing else', async () => {
  const keys = createLocalKeyService(memoryKeyVault());
  const key = cryptoRegistry.randomBytes(32);
  const wrapped = await keys.wrap(a, use, key);
  assert.deepEqual(await keys.unwrap(a, use, wrapped), key);
  assert.equal(JSON.stringify(wrapped).includes(Buffer.from(key).toString('base64url')), false);
  await keys.wrap(b, use, key);
  await assert.rejects(keys.unwrap(b, use, wrapped), code(ErrorCodes.INTEGRITY_FAILED));
  await assert.rejects(keys.unwrap(a, { ...use, purpose: 'other' }, wrapped), code(ErrorCodes.INTEGRITY_FAILED));
  await assert.rejects(keys.unwrap(a, { ...use, keyId: 'data-2' }, wrapped), code(ErrorCodes.INTEGRITY_FAILED));
  await assert.rejects(createLocalKeyService(memoryKeyVault()).unwrap(a, use, wrapped), code(ErrorCodes.CREDENTIAL_MISSING));
});

test('a new version wraps from then on and the earlier one goes on opening; a destroyed key opens nothing, and only the platform does either', async () => {
  const vault = memoryKeyVault();
  const keys = createLocalKeyService(vault, { name: 'here' });
  const key = cryptoRegistry.randomBytes(32);
  assert.equal(await keys.current(a), undefined);
  const first = await keys.wrap(a, use, key);
  assert.deepEqual([first.by, await keys.current(a)], ['here:1', 'here:1']);
  assert.equal(await keys.rotate(root, a.tenantId), 'here:2');
  const second = await keys.wrap(a, use, key);
  assert.equal(second.by, 'here:2');
  assert.deepEqual([await keys.unwrap(a, use, first), await keys.unwrap(a, use, second)], [key, key]);
  const other = await keys.wrap(b, use, key);
  await assert.rejects(keys.destroy(a as never, a.tenantId), code(ErrorCodes.TENANT_SCOPE_VIOLATION));
  await assert.rejects(keys.rotate(a as never, a.tenantId), code(ErrorCodes.TENANT_SCOPE_VIOLATION));
  await keys.destroy(root, a.tenantId);
  await keys.destroy(root, a.tenantId);
  for (const wrapped of [first, second]) await assert.rejects(keys.unwrap(a, use, wrapped), code(ErrorCodes.CREDENTIAL_MISSING));
  assert.deepEqual(await keys.unwrap(b, use, other), key);
  // Two nodes that make the same version at once agree on one key.
  const [one, two] = await Promise.all([vault.add(a.tenantId, 1, new Uint8Array(32).fill(1)), vault.add(a.tenantId, 1, new Uint8Array(32).fill(2))]);
  assert.deepEqual(one, two);
});
