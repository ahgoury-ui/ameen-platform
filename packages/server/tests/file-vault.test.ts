/** The directory with the wrapping keys of tenants: what two nodes, a new wrapping key and an erasure do to it. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ErrorCodes, PlatformError, createLocalKeyService, cryptoRegistry, platformScope, tenantScope, type TenantId } from '@ameen/kernel';
import { fileKeyVault, parseWrappingKeys } from '../src/keys/file-vault.js';

const made: string[] = [];
after(() => made.forEach((path) => rmSync(path, { recursive: true, force: true })));
const place = (): string => (made.push(mkdtempSync(join(tmpdir(), 'ameen-keys-'))), join(made.at(-1) as string, 'keys'));
const entry = (name: string): string => `${name}:${Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url')}`;
const [a, b] = ['tenant-a' as TenantId, 'tenant-b' as TenantId];
const code = (expected: string) => (error: unknown): boolean => error instanceof PlatformError && error.code === expected;
const key = (fill: number): Uint8Array => new Uint8Array(32).fill(fill);

test('a key file is sealed under the wrapping key, bound to its tenant and version, and two nodes that make one agree on it', async () => {
  const [directory, wrapping] = [place(), parseWrappingKeys(entry('w1'))];
  const [one, two] = [fileKeyVault({ directory, wrapping }), fileKeyVault({ directory, wrapping })];
  assert.deepEqual(await one.read(a), []);
  const kept = await Promise.all([one.add(a, 1, key(1)), two.add(a, 1, key(2)), one.add(a, 1, key(3))]);
  assert.deepEqual(kept[1], kept[0]);
  assert.deepEqual(kept[2], kept[0]);
  assert.deepEqual(await two.read(a), [{ version: 1, key: kept[0] }]);
  assert.deepEqual(readdirSync(directory), ['tenant-a.1.key'], 'something was left beside the key');
  const text = readFileSync(join(directory, 'tenant-a.1.key'), 'utf8');
  for (const form of ['base64url', 'base64', 'hex'] as const) assert.equal(text.includes(Buffer.from(kept[0] as Uint8Array).toString(form)), false);
  // Put in the place of another tenant, or of another version, it does not open; nor under another wrapping key.
  writeFileSync(join(directory, 'tenant-b.1.key'), text);
  await assert.rejects(one.read(b), code(ErrorCodes.INTEGRITY_FAILED));
  writeFileSync(join(directory, 'tenant-b.1.key'), text.replace('"tenant":"tenant-a"', '"tenant":"tenant-b"'));
  await assert.rejects(one.read(b), code(ErrorCodes.INTEGRITY_FAILED));
  await assert.rejects(fileKeyVault({ directory, wrapping: parseWrappingKeys(entry('w1')) }).read(a), code(ErrorCodes.INTEGRITY_FAILED));
  await assert.rejects(fileKeyVault({ directory, wrapping: parseWrappingKeys(entry('other')) }).read(a), code(ErrorCodes.INTEGRITY_FAILED));
});

test('a new wrapping key in front seals the files again as they are read; an erasure leaves no file of the tenant and all of the others', async () => {
  const directory = place();
  const [old, next] = [entry('w1'), entry('w2')];
  const first = fileKeyVault({ directory, wrapping: parseWrappingKeys(old) });
  await first.add(a, 1, key(1));
  await first.add(a, 2, key(2));
  await first.add(b, 1, key(3));
  const both = fileKeyVault({ directory, wrapping: parseWrappingKeys(`${next},${old}`) });
  assert.deepEqual(await both.read(a), [{ version: 1, key: key(1) }, { version: 2, key: key(2) }]);
  // From here the earlier wrapping key is not needed for these files.
  assert.deepEqual(await fileKeyVault({ directory, wrapping: parseWrappingKeys(next) }).read(a), [{ version: 1, key: key(1) }, { version: 2, key: key(2) }]);
  await both.remove(a);
  await both.remove(a);
  assert.deepEqual(readdirSync(directory), ['tenant-b.1.key']);
  assert.deepEqual(await both.read(a), []);
  assert.deepEqual(await both.read(b), [{ version: 1, key: key(3) }]);
});

test('without a wrapping key the files hold the keys as they are; with one they are refused until the deployment says it adopts them, and are sealed then; a wrapping key that is no key is refused without being repeated', async () => {
  const directory = place();
  await fileKeyVault({ directory, wrapping: [] }).add(a, 1, key(7));
  assert.match(readFileSync(join(directory, 'tenant-a.1.key'), 'utf8'), /"key":"BwcH/);
  // Where there is a wrapping key, a file that is not sealed could be anybody's: it is refused, and stays as it is, unless the deployment says it is moving to one.
  const wrapping = parseWrappingKeys(entry('w1'));
  await assert.rejects(fileKeyVault({ directory, wrapping }).read(a), code(ErrorCodes.INTEGRITY_FAILED));
  await assert.rejects(createLocalKeyService(fileKeyVault({ directory, wrapping }), { name: 'file' }).wrap(tenantScope(a), { purpose: 'data', keyId: 'data-1' }, key(1)), code(ErrorCodes.INTEGRITY_FAILED));
  writeFileSync(join(directory, 'tenant-a.2.key'), JSON.stringify({ v: 1, tenant: a, version: 2, key: Buffer.from(key(66)).toString('base64url') }));
  await assert.rejects(fileKeyVault({ directory, wrapping }).read(a), code(ErrorCodes.INTEGRITY_FAILED));
  rmSync(join(directory, 'tenant-a.2.key'));
  assert.match(readFileSync(join(directory, 'tenant-a.1.key'), 'utf8'), /"key":"BwcH/);
  assert.deepEqual(await fileKeyVault({ directory, wrapping, adoptUnsealed: true }).read(a), [{ version: 1, key: key(7) }]);
  assert.match(readFileSync(join(directory, 'tenant-a.1.key'), 'utf8'), /"sealed":/);
  assert.deepEqual(await fileKeyVault({ directory, wrapping }).read(a), [{ version: 1, key: key(7) }]);
  for (const text of ['', 'w1:short', `${entry('w1')} ${entry('w1')}`, 'not a key at all', Array.from({ length: 9 }, (_, n) => entry(`w${n}`)).join(',')]) {
    assert.throws(() => parseWrappingKeys(text), (error: PlatformError) => error.code === ErrorCodes.CREDENTIAL_MISSING && (text.length < 10 || !error.message.includes(text.slice(3, 40))));
  }
});

test('the key service on files: a destroyed tenant opens nothing, also for a node that starts afterwards', async () => {
  const [directory, wrapping] = [place(), parseWrappingKeys(entry('w1'))];
  const keys = createLocalKeyService(fileKeyVault({ directory, wrapping }), { name: 'file' });
  const use = { purpose: 'data', keyId: 'data-1' };
  const wrapped = await keys.wrap(tenantScope(a), use, key(9));
  assert.equal(wrapped.by, 'file:1');
  await keys.rotate(platformScope(), a);
  assert.equal((await keys.wrap(tenantScope(a), use, key(9))).by, 'file:2');
  await keys.destroy(platformScope(), a);
  const later = createLocalKeyService(fileKeyVault({ directory, wrapping }), { name: 'file' });
  await assert.rejects(later.unwrap(tenantScope(a), use, wrapped), code(ErrorCodes.CREDENTIAL_MISSING));
});
