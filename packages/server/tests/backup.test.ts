/** Backups as files: what is refused, and that a restore that fails leaves nothing. The drill with a running server is tools/tests/restore-drill.test.ts. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { cryptoRegistry, isPlatformError, isoTimestamp, platformScope, systemClock, tenantScope, type Tenant } from '@ameen/kernel';
import { SqliteStore } from '@ameen/store';
import { createLocalSigner, createTrust } from '@ameen/trust';
import { makeSigningKeys, restoreBackup, runBackup, runRestore, takeBackup } from '../src/index.js';
import { keepFresh } from '../src/backup/backup.js';
import { RESERVED_TENANT, createPlatformLog } from '../src/platform-log.js';

const directory = mkdtempSync(join(tmpdir(), 'ameen-backup-'));
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
const at = (name: string): string => join(directory, name);
const KEY = cryptoRegistry.randomBytes(32);
const keys = makeSigningKeys('test');
const signer = createLocalSigner(keys);
const live = at('live.db');
const DOCUMENT = 'The desk opens at nine.';
let backup = '';

const trustOn = (store: SqliteStore) => createTrust({ storage: store.storage, signer, platformLog: createPlatformLog(store.storage), platformTenant: RESERVED_TENANT, checkpointEvery: 5 });
async function on<T>(path: string, work: (store: SqliteStore) => Promise<T>): Promise<T> {
  const store = new SqliteStore({ path, durable: false });
  try {
    return await work(store);
  } finally {
    await store.platform.close(platformScope());
  }
}

before(async () => {
  await on(live, async (store) => {
    await store.platform.migrate(platformScope());
    const trust = trustOn(store);
    const at = isoTimestamp(systemClock);
    for (const id of ['demo-shop', 'demo-bank']) {
      const scope = tenantScope(id);
      await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at } as Tenant);
      for (let n = 0; n < 8; n += 1) await trust.ledger.append(scope, { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: `thing:${n}`, data: { n }, occurredAt: at });
      await store.storage.blobs.put(scope, 'knowledge/hours', new TextEncoder().encode(DOCUMENT));
    }
    await trust.ledger.appendPlatform(platformScope(), { type: 'test.happened', actor: { kind: 'system', id: 'test' }, subject: 'platform', data: {}, occurredAt: at });
  });
  backup = (await takeBackup({ from: { kind: 'sqlite', path: live }, key: KEY, directory })).file;
});

let count = 0;
/** Restores into a new place. When it fails, there must be nothing there. */
async function restore(file: string, more: Partial<Parameters<typeof restoreBackup>[0]> = {}) {
  const name = `restored-${(count += 1)}.db`;
  try {
    return { path: at(name), done: await restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: at(name) }, signer, ...more }) };
  } catch (error) {
    assert.deepEqual(readdirSync(directory).filter((one) => one.startsWith(name)), [], 'nothing is left of it');
    throw error;
  }
}
const refuses = (work: Promise<unknown>, code: string, says: RegExp): Promise<void> =>
  assert.rejects(work, (error) => isPlatformError(error) && error.code === code && says.test(error.message) ? true : assert.fail(`${String((error as { code?: string }).code)}: ${String(error)}`));

/** The same data with something done to it by hand, as a backup. */
async function altered(name: string, change: (db: DatabaseSync) => void): Promise<string> {
  const path = at(`${name}.db`);
  await restoreBackup({ file: backup, key: KEY, into: { kind: 'sqlite', path }, signer });
  const db = new DatabaseSync(path);
  change(db);
  db.close();
  return (await takeBackup({ from: { kind: 'sqlite', path }, key: KEY, directory, now: () => new Date(Date.now() + 1000 * (count += 1)) })).file;
}

test('a backup is restored: every ledger is verified, every file read, and the restore is on record', async () => {
  const { path, done } = await restore(backup);
  assert.deepEqual(done.ledgers.map(({ ledger }) => ledger), ['platform', 'tenant/demo-bank', 'tenant/demo-shop']);
  assert.ok(done.ledgers.every(({ records }) => records > 0));
  assert.deepEqual([done.documents, done.damage, done.erasing], [2, [], []]);
  await on(path, async (store) => {
    await store.platform.ready(platformScope());
    const { records } = await trustOn(store).ledger.read(platformScope(), { limit: 10 });
    const noted = records.at(-1)?.body as { type: string; data: unknown };
    assert.deepEqual([noted.type, noted.data], ['store.restored', { takenAt: done.takenAt, tenants: 2, accepted: [] }]);
  });
});

test('a backup says nothing of what is in it to whoever has no key, and is its owner\'s alone', async () => {
  const bytes = readFileSync(backup, 'latin1');
  for (const word of ['demo-shop', 'happened', DOCUMENT, Buffer.from(DOCUMENT).toString('base64').slice(0, 20), Buffer.from(KEY).toString('base64url')]) assert.ok(!bytes.includes(word), word);
  if (process.platform !== 'win32') assert.equal(statSync(backup).mode & 0o777, 0o600);
  await refuses(restore(backup, { key: cryptoRegistry.randomBytes(32) }), 'credential_missing', /another key/);
});

test('a backup that is damaged anywhere, cut short or put together from two is refused', async () => {
  const text = readFileSync(backup, 'latin1');
  const lines = text.trimEnd().split('\n');
  assert.ok(lines.length > 4);
  const other = readFileSync((await takeBackup({ from: { kind: 'sqlite', path: live }, key: KEY, directory, now: () => new Date(0) })).file, 'latin1').trimEnd().split('\n');
  const join_ = (parts: readonly string[]): string => `${parts.join('\n')}\n`;
  const flipped = (line: number, place: number): string => join_(lines.map((one, index) => (index === line ? `${one.slice(0, place)}${one[place] === 'A' ? 'B' : 'A'}${one.slice(place + 1)}` : one)));
  const cases: Record<string, string> = {
    'a letter of the first line': text.replace('"takenAt":"2', '"takenAt":"3'),
    'a letter of the salt': text.replace(/"salt":"./, (found) => `${found.slice(0, -1)}${found.endsWith('A') ? 'B' : 'A'}`),
    'a letter in the middle': flipped(3, 60),
    'a letter of the last line': flipped(lines.length - 1, 50),
    'the last line gone': join_(lines.slice(0, -1)),
    'only the first line': join_(lines.slice(0, 1)),
    'a line in the middle gone': join_(lines.filter((_, index) => index !== 2)),
    'two lines changed about': join_([lines[0] as string, lines[2] as string, lines[1] as string, ...lines.slice(3)]),
    'a line twice': join_([...lines.slice(0, 2), lines[1] as string, ...lines.slice(2)]),
    'a line of another backup': join_(lines.map((line, index) => (index === 2 ? (other[2] as string) : line))),
    'a fourth part after the three of a line': join_(lines.map((line, index) => (index === 2 ? `${line}.AAAA` : line))),
    'something after the end': `${text}more\n`,
    'cut in the middle of a line': text.slice(0, -20),
    'its last line end gone': text.slice(0, -1),
  };
  for (const [name, content] of Object.entries(cases)) {
    writeFileSync(at('bad.backup'), content, 'latin1');
    assert.notEqual(content, text, name);
    await refuses(restore(at('bad.backup')), 'integrity_failed', /damaged or not complete/).catch((error: Error) => assert.fail(`${name}: ${error.message}`));
  }
  writeFileSync(at('bad.backup'), '');
  await refuses(restore(at('bad.backup')), 'integrity_failed', /empty/);
  writeFileSync(at('bad.backup'), 'hello\n');
  await refuses(restore(at('bad.backup')), 'validation_failed', /no backup/);
});

test('a missing file is refused before anything is made', async () => {
  await assert.rejects(restore(at('nowhere.backup')), /ENOENT/);
});

test('a ledger that was altered in the database is found, whichever way, and named; a key that signed nothing here finds all of them', async () => {
  const shop = "tenant_id = 'demo-shop' AND stream = 'trust.ledger'";
  const changes: Record<string, [sql: string, finding: RegExp]> = {
    changed: [`UPDATE events SET data = replace(data, '"n":3', '"n":4') WHERE ${shop} AND data LIKE '%"n":3%'`, /tenant\/demo-shop: hash_mismatch/],
    missing: [`DELETE FROM events WHERE ${shop} AND sequence = 3`, /tenant\/demo-shop: (records_missing|broken_link)/],
    shortened: [`DELETE FROM events WHERE ${shop} AND sequence > 4; UPDATE event_streams SET last_sequence = 4 WHERE ${shop}`, /tenant\/demo-shop: /],
    platform: [`UPDATE events SET data = replace(data, 'platform', 'platf0rm') WHERE tenant_id = '${RESERVED_TENANT}'`, /^platform: /m],
  };
  for (const [name, [sql, finding]] of Object.entries(changes)) {
    const file = await altered(name, (db) => db.exec(sql));
    await refuses(restore(file), 'integrity_failed', finding);
  }
  await refuses(restore(backup, { signer: createLocalSigner(makeSigningKeys('another')) }), 'integrity_failed', /checkpoint_invalid/);
});

test('a stored file that is not what was stored is found, also when nothing else is wrong', async () => {
  const file = await altered('file', (db) => db.exec("UPDATE blobs SET bytes = CAST(replace(CAST(bytes AS TEXT), 'nine', 'five') AS BLOB) WHERE tenant_id = 'demo-bank'"));
  await refuses(restore(file), 'integrity_failed', /tenant\/demo-bank: the file knowledge\/hours/);
});

test('rows of a tenant that is not in the list are damage and never come back unseen; accepted, they are looked at like the others', async () => {
  const gone = "DELETE FROM tenants WHERE id = 'demo-shop'";
  await refuses(restore(await altered('orphan', (db) => db.exec(gone))), 'integrity_failed', /tenant\/demo-shop: .*not in the list of tenants/);
  // A mark of an erasure explains rows that are left, and not that nobody is named to whom they belong.
  await refuses(restore(await altered('orphan-marked', (db) => db.exec(`${gone}; INSERT INTO erasures (id, mark) VALUES ('demo-shop', 'm')`))), 'integrity_failed', /not in the list of tenants/);
  const file = await altered('orphan-changed', (db) => db.exec(`${gone}; UPDATE blobs SET bytes = x'00' WHERE tenant_id = 'demo-shop'`));
  const { done } = await restore(file, { acceptDamage: ['tenant/demo-shop'] });
  assert.match(done.damage.join('\n'), /not in the list of tenants[^]*the file knowledge\/hours/);
  assert.ok(done.ledgers.some(({ ledger, records }) => ledger === 'tenant/demo-shop' && records > 0));
});

test('a tenant that was never used comes back, and that its ledger holds nothing is said', async () => {
  const file = await altered('new', (db) => db.exec("INSERT INTO tenants (id, value, version) SELECT 'demo-hotel', replace(value, 'demo-shop', 'demo-hotel'), 1 FROM tenants WHERE id = 'demo-shop'"));
  const { done } = await restore(file);
  assert.equal(done.ledgers.find(({ ledger }) => ledger === 'tenant/demo-hotel')?.records, 0);
  const environment = { STORE: 'sqlite', STORE_PATH: at('new-back.db'), BACKUP_KEY_REF: 'env:THE_KEY', THE_KEY: Buffer.from(KEY).toString('base64url'), SIGNING_KEY_REF: 'env:SIGNING', SIGNING: JSON.stringify(keys.map((key) => cryptoRegistry.exportPrivateKey(key))) };
  const said = (await runRestore(environment, [file])).join('\n');
  assert.match(said, /tenant\/demo-hotel holds no record.*never used/);
  for (const { ledger, records } of done.ledgers) if (records > 0) assert.ok(said.includes(`the ledger ${ledger} holds ${records} records`), ledger);
});

test('damage that was looked at is accepted by the name of its ledger, stays visible, and lets nothing else through', async () => {
  const file = await altered('two', (db) => db.exec("DELETE FROM events WHERE stream = 'trust.ledger' AND sequence = 3 AND tenant_id IN ('demo-shop', 'demo-bank')"));
  await refuses(restore(file, { acceptDamage: ['tenant/demo-shop'] }), 'integrity_failed', /demo-bank/);
  const { path, done } = await restore(file, { acceptDamage: ['tenant/demo-shop', 'tenant/demo-bank'] });
  assert.ok(done.damage.length >= 2);
  await on(path, async (store) => assert.equal((await trustOn(store).ledger.verify(tenantScope('demo-shop'))).ok, false));
});

test('a tenant that was being erased does not stop a restore, and is named so that the erasure is made again', async () => {
  const file = await altered('erasing', (db) => db.exec("INSERT INTO erasures (id, mark) VALUES ('demo-bank', 'm'); DELETE FROM events WHERE tenant_id = 'demo-bank' AND sequence < 4"));
  assert.deepEqual((await restore(file)).done.erasing, ['demo-bank']);
});

test('a copy of a newer schema and a place that is not empty are refused', async () => {
  const file = await altered('newer', (db) => db.exec("INSERT INTO schema_migrations VALUES ('0099_from_the_future', 'x', 0)"));
  await refuses(restore(file), 'validation_failed', /0099_from_the_future.*does not know/);
  await refuses(restoreBackup({ file: backup, key: KEY, into: { kind: 'sqlite', path: live }, signer }), 'conflict', /empty place only/);
  await on(live, async (store) => assert.equal((await trustOn(store).ledger.verify(tenantScope('demo-shop'))).ok, true));
});

test('a backup that fails leaves no file, and old ones are removed only when a new one is whole', async () => {
  const own = mkdtempSync(at('kept-'));
  let day = 0;
  const take = (path: string, keep?: number) => takeBackup({ from: { kind: 'sqlite', path }, key: KEY, directory: own, now: () => new Date(Date.UTC(2026, 0, (day += 1))), ...(keep === undefined ? {} : { keep }) });
  for (let n = 0; n < 3; n += 1) await take(live);
  writeFileSync(join(own, 'ameen-notes.txt'), 'not ours');
  await assert.rejects(take(at('nowhere.db'), 1));
  await refuses(take(live, 0), 'validation_failed', /at least one/);
  assert.equal(readdirSync(own).length, 4);
  const { removed, file } = await take(live, 2);
  assert.equal(removed.length, 2);
  const left = readdirSync(own).sort();
  assert.deepEqual([left.length, left.at(1) === undefined ? '' : join(own, left[1] as string), left[2]], [3, file, 'ameen-notes.txt']);
});

test('what a killed backup left is removed by the next one, and never what another one is writing or somebody else put there', async () => {
  const own = mkdtempSync(at('killed-'));
  const [killed, running] = ['ameen-20260101T000000000Z.backup.unfinished', 'ameen-20260102T000000000Z.backup.unfinished'];
  const others = ['notes.unfinished', 'ameen-20260101T000000000Z.backup.unfinished.txt'];
  for (const name of [killed, running, ...others]) writeFileSync(join(own, name), 'a part');
  const old = new Date(Date.now() - 2 * 60 * 60_000);
  for (const name of [killed, ...others]) utimesSync(join(own, name), old, old);
  const { file, abandoned } = await takeBackup({ from: { kind: 'sqlite', path: live }, key: KEY, directory: own });
  assert.deepEqual(abandoned, [killed]);
  assert.deepEqual(readdirSync(own).map((name) => join(own, name)).sort(), [file, ...[running, ...others].map((name) => join(own, name))].sort());
});

test('a backup says all the time it runs that it does, however long the database lets it wait', async () => {
  const own = mkdtempSync(at('long-'));
  const path = join(own, 'ameen-20260101T000000000Z.backup.unfinished');
  writeFileSync(path, '');
  const old = new Date(Date.now() - 2 * 60 * 60_000);
  utimesSync(path, old, old);
  const stop = keepFresh(path, 10);
  try {
    for (let tries = 0; tries < 200 && statSync(path).mtimeMs < Date.now() - 60_000; tries += 1) await sleep(10);
    assert.ok(statSync(path).mtimeMs > Date.now() - 60_000);
  } finally {
    stop();
  }
});

test('the programs take their settings from the variables of the server, and never repeat a secret', async () => {
  const own = mkdtempSync(at('programs-'));
  const secret = Buffer.from(KEY).toString('base64url');
  const environment = { STORE: 'sqlite', STORE_PATH: live, BACKUP_KEY_REF: 'env:THE_KEY', THE_KEY: `${secret}\n`, SIGNING_KEY_REF: 'file:signing-key', SECRETS_DIR: own };
  writeFileSync(join(own, 'signing-key'), JSON.stringify(keys.map((key) => cryptoRegistry.exportPrivateKey(key))));
  const [said = ''] = await runBackup(environment, [own, '--keep', '3']);
  const file = /backup: (.*\.backup) holds everything/.exec(said)?.[1] ?? '';
  const lines = await runRestore({ ...environment, STORE_PATH: join(own, 'back.db') }, [file]);
  assert.match(lines.join('\n'), /2 files, and 3 ledgers/);
  for (const [change, args, says] of [
    [{ THE_KEY: secret.slice(0, 20) }, [own], /32 random bytes/],
    [{ THE_KEY: undefined }, [own], /BACKUP_KEY_REF .* cannot be read/],
    [{ BACKUP_KEY_REF: undefined }, [own], /BACKUP_KEY_REF must name/],
    [{ STORE: 'memory' }, [own], /keeps nothing/],
    [{ STORE: 'postgres', STORE_URL_REF: 'env:NO_URL', NO_URL: 'none' }, [own], /nobody has written the connection string of the role for backups/],
    [{}, [], /name one directory/],
  ] as const) {
    await assert.rejects(runBackup({ ...environment, ...change }, args), (error: Error) => says.test(error.message) && !error.message.includes(secret.slice(0, 20)));
  }
  await assert.rejects(runRestore({ ...environment, SIGNING_KEY_REF: undefined, STORE_PATH: join(own, 'x.db') }, [file]), /SIGNING_KEY_REF must name/);
});
