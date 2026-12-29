/** The directory with the wrapping keys of tenants: what two nodes, a new wrapping key and an erasure do to it. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import * as realFiles from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ErrorCodes, PlatformError, createLocalKeyService, cryptoRegistry, platformScope, tenantScope, type TenantId } from '@ameen/kernel';
import { fileKeyVault, parseWrappingKeys, type Files } from '../src/keys/file-vault.js';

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

test('a node that stopped while it made a key file leaves a file that holds the key: an erasure removes that too, and no lock stays behind', async () => {
  const [directory, wrapping] = [place(), parseWrappingKeys(entry('w1'))];
  const vault = fileKeyVault({ directory, wrapping });
  await vault.add(a, 1, key(1));
  await vault.add(b, 1, key(2));
  // What is there between the moment a file got its name and the moment the working file is taken away.
  for (const tenant of [a, b]) writeFileSync(join(directory, `${tenant}.1.key.AbCd_-12.tmp`), readFileSync(join(directory, `${tenant}.1.key`)));
  await vault.remove(a);
  assert.deepEqual(readdirSync(directory).sort(), ['tenant-b.1.key', 'tenant-b.1.key.AbCd_-12.tmp']);
  // A node that stopped while it held the lock does not keep the tenant from being erased for ever.
  writeFileSync(join(directory, 'tenant-b.lock'), '');
  utimesSync(join(directory, 'tenant-b.lock'), new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  await vault.remove(b);
  assert.deepEqual(readdirSync(directory), []);
});

test('a key file that was removed is not put back by a node that had read it to seal it again', async () => {
  const directory = place();
  const [old, next] = [entry('w1'), entry('w2')];
  await fileKeyVault({ directory, wrapping: parseWrappingKeys(old) }).add(a, 1, key(1));
  const wrapping = parseWrappingKeys(`${next},${old}`);
  const eraser = fileKeyVault({ directory, wrapping });
  let reads = 0;
  // The file is read; before this node seals it again, another one erases the tenant.
  const files: Files = { ...realFiles, readFile: (async (...args: Parameters<typeof realFiles.readFile>) => {
    const text = await realFiles.readFile(...args);
    if ((reads += 1) === 1) await eraser.remove(a);
    return text;
  }) as typeof realFiles.readFile };
  const failures: unknown[] = [];
  assert.deepEqual(await fileKeyVault({ directory, wrapping, files, onError: (error) => failures.push(error) }).read(a), [{ version: 1, key: key(1) }], 'what was read before the erasure');
  assert.deepEqual([readdirSync(directory), failures], [[], []]);
  assert.deepEqual(await eraser.read(a), []);
  // The same between two tenants of the same id: the key of the tenant that was made again is not replaced by the one of before.
  await eraser.add(a, 1, key(1));
  reads = 0;
  const again: Files = { ...realFiles, readFile: (async (...args: Parameters<typeof realFiles.readFile>) => {
    const text = await realFiles.readFile(...args);
    if ((reads += 1) === 1) {
      await eraser.remove(a);
      await fileKeyVault({ directory, wrapping: parseWrappingKeys(next) }).add(a, 1, key(5));
    }
    return text;
  }) as typeof realFiles.readFile };
  const stale = fileKeyVault({ directory, wrapping: parseWrappingKeys(`${entry('w3')},${next},${old}`), files: again });
  await stale.read(a);
  assert.deepEqual(await eraser.read(a), [{ version: 1, key: key(5) }]);
});

test('a new key file is on the disk, and its name in the directory, before the key is used; one that cannot be sealed again is told', async () => {
  const [directory, wrapping] = [place(), parseWrappingKeys(entry('w1'))];
  const steps: string[] = [];
  const files: Files = {
    ...realFiles,
    open: (async (path: string, ...rest: unknown[]) => {
      const handle = await (realFiles.open as (...args: unknown[]) => Promise<realFiles.FileHandle>)(path, ...rest);
      const what = path.endsWith('.tmp') ? 'key' : path.endsWith('.lock') ? 'lock' : 'directory';
      return new Proxy(handle, { get: (target, name) => (name === 'sync' ? async () => (steps.push(`sync ${what}`), target.sync()) : typeof Reflect.get(target, name) === 'function' ? (Reflect.get(target, name) as (...args: unknown[]) => unknown).bind(target) : Reflect.get(target, name)) });
    }) as typeof realFiles.open,
    link: async (from, to) => (steps.push('name'), realFiles.link(from, to)),
  };
  const kept = await fileKeyVault({ directory, wrapping, files }).add(a, 1, key(4));
  steps.push('used');
  assert.deepEqual(kept, key(4));
  const order = steps.filter((step) => step !== 'sync directory');
  assert.deepEqual(order, ['sync key', 'name', 'used']);
  // A directory can be opened and synced on the systems the platform is deployed on; where it cannot, nothing is promised.
  if (process.platform !== 'win32') assert.deepEqual(steps, ['sync key', 'name', 'sync directory', 'used']);

  const failures: unknown[] = [];
  const stuck: Files = { ...realFiles, rename: async () => Promise.reject(Object.assign(new Error('no'), { code: 'EACCES' })) };
  const first = entry('w1');
  const second = place();
  await fileKeyVault({ directory: second, wrapping: parseWrappingKeys(first) }).add(a, 1, key(6));
  assert.deepEqual(await fileKeyVault({ directory: second, wrapping: parseWrappingKeys(`${entry('w2')},${first}`), files: stuck, onError: (error) => failures.push(error) }).read(a), [{ version: 1, key: key(6) }]);
  assert.equal(failures.length, 1, 'nobody is told that the earlier wrapping key is still needed');
  assert.deepEqual(readdirSync(second), ['tenant-a.1.key'], 'something was left beside the key');
});
