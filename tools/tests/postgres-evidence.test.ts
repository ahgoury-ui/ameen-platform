/** Evidence and the archive of a tenant on PostgreSQL with row-level security, from rows that are sealed: both hold what can be read and verify offline. Run with `npm run test:postgres`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import { backupUrl, createDatabase, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { dump } from '../../packages/store/tests/sealed-kit.js';
import { adminWorld } from './admin-helpers.js';
import { jsonOf, offline, opened } from './parcel-kit.js';

const BANK = 'demo-bank';
const MARK = 'Marigoldstreet';

await withPostgres('PostgreSQL: evidence and an archive from sealed rows', async () => {
  test('a pack of evidence and the archive of a tenant on PostgreSQL verify offline and can be read, and the rows they were made from cannot', { timeout: 5 * 60_000 }, async (t) => {
    const database = await createDatabase('sealed_evidence', { pgvector: true, rowLevelSecurity: true });
    let stop = async (): Promise<void> => undefined;
    t.after(async () => {
      await stop();
      await database.drop();
    });
    const signingKey = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
    const wrappingKey = `w1:${Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url')}`;
    const world = await adminWorld(t, {
      tenants: [BANK, 'demo-shop'],
      config: { store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, trust: { signingKeyRef: 'env:SIGNING_KEY' }, keys: { wrappingKeyRef: 'env:WRAPPING_KEY' } },
      server: { environment: { DATABASE_URL: database.service, SIGNING_KEY: signingKey, WRAPPING_KEY: wrappingKey } },
    });
    stop = async () => void (await world.server.stop());
    const token = world.token(BANK, 'cust-901');
    assert.equal((await world.say(BANK, await world.session(BANK, token), 'show my cards', { token })).status, 200);
    const { request } = await world.ok(BANK, 'demo-privacy', '/data-requests', { body: { subjectId: 'cust-901', type: 'access', channel: 'web' } });
    await world.ok(BANK, 'demo-privacy', `/data-requests/${request.id}/note`, { body: { text: `they have moved to ${MARK}` } });

    const day = new Date().toISOString().slice(0, 10);
    const pack = await world.ask(BANK, 'demo-auditor', '/evidence/packs', { body: { framework: 'cbuae', from: day, to: day } });
    assert.equal(pack.status, 200, pack.text.slice(0, 300));
    const change = (await world.twoPeople(BANK, 'demo-admin', 'demo-privacy', '/archive/changes', {})).id as string;
    const archive = await world.ask(BANK, 'demo-admin', '/archive', { body: { change } });
    assert.equal(archive.status, 200, archive.text.slice(0, 300));

    const verify = offline(t);
    const keys = JSON.stringify(await world.server.modules.trust.ledger.publicKeys());
    const [packed, archived] = [
      verify({ 'pack.tar': pack.bytes, 'keys.json': keys }, 'pack.tar', '--keys', 'keys.json'),
      verify({ 'archive.tar': archive.bytes, 'keys.json': keys }, 'archive.tar', '--keys', 'keys.json'),
    ];
    assert.equal(packed.status, 0, packed.output);
    assert.match(packed.output, /VERIFIED evidence of demo-bank/);
    assert.equal(archived.status, 0, archived.output);
    assert.match(archived.output, /VERIFIED tenant-archive of demo-bank/);

    const files = await opened(archive.bytes);
    assert.deepEqual(jsonOf(files, 'manifest.json').about.notKnown, []);
    const text = Buffer.from(archive.bytes).toString('utf8');
    assert.ok(text.includes(MARK), 'the archive is for the tenant to read');
    assert.equal(text.includes('$sealed'), false, 'nothing in it is as the store keeps it');
    assert.equal(text.includes('store.keys'), false, 'and no key of the tenant, wrapped or not');
    assert.equal(text.includes(wrappingKey.slice(3)), false);
    assert.ok(jsonOf(await opened(pack.bytes), 'data-requests.json').received === 1);

    const rows = await dump({ kind: 'postgres', url: backupUrl(database) });
    assert.ok(rows.includes('$sealed') && rows.includes('store.keys'));
    for (const hidden of [MARK, wrappingKey.slice(3)]) assert.equal(rows.includes(hidden), false, hidden);
  });
});
