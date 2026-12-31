/** Everything of a tenant in one file, made by a running server and checked by the offline tool, which has nothing but the file and the public keys. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { ErrorCodes, cryptoRegistry, sessionName, tenantScope, type JsonObject, type StoragePort } from '@ameen/kernel';
import { fateOf } from '@ameen/control-plane';
import type { StoreAdapter } from '@ameen/store';
import type { TarFile } from '@ameen/trust';
import { plainRows, makePng } from '../../packages/knowledge/tests/make-pictures.js';
import { fakePictures } from '../../packages/server/tests/picture-kit.js';
import { adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';
import { SETTINGS, SHOP, furnish, reply } from './admin-tenant.js';
import { jsonOf, linesOf, offline, opened, packed, textOf } from './parcel-kit.js';

const HOTEL = 'demo-hotel';
const HOUR = 3_600_000;
const LONG = { timeout: 5 * 60_000 };
const SECRET = 'very-secret-value';
const PICTURE = makePng({ width: 64, height: 64, rows: plainRows(64, 64, () => 255) });
const scope = tenantScope(SHOP);

interface Leaver extends AdminWorld {
  readonly raw: StoragePort;
  wait(ms: number): void;
  before(run: Before | undefined): void;
  /** Two people agree to an archive; answers with the request. */
  agreed(): Promise<string>;
  fetch(who: string, change: string): ReturnType<AdminWorld['ask']>;
}

async function leaver(t: TestContext): Promise<Leaver> {
  let ahead = 0;
  let run: Before | undefined;
  let raw: StoreAdapter | undefined;
  const now = (): number => Date.now() + ahead;
  const claims = () => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 600 });
  const between = watched((call, args) => run?.(call, args));
  const world = await adminWorld(t, {
    tenants: [SHOP, HOTEL], settings: SETTINGS, claims,
    server: { clock: { now }, transport: async () => reply, environment: { 'demo-shop_KEY': SECRET }, pictures: fakePictures({ 1: ['Gift wrapping costs [30] riyals'] }), wrapStore: (store) => between((raw = store)) },
  });
  return {
    ...world, raw: (raw as unknown as StoreAdapter).storage, wait: (ms) => void (ahead += ms), before: (next) => void (run = next),
    agreed: async () => (await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/archive/changes', {})).id as string,
    fetch: (who, change) => world.ask(SHOP, who, '/archive', { body: { change } }),
  };
}

async function talk(world: AdminWorld, tenant: string, customer: string, text: string): Promise<string> {
  const token = world.token(tenant, customer);
  const session = await world.session(tenant, token);
  assert.equal((await world.say(tenant, session, text, { token })).status, 200);
  return session;
}

/** A tenant with something everywhere: its whole configuration, a scanned document, customers, requests and keys. */
async function lived(world: Leaver): Promise<{ readonly key: string; readonly session: string }> {
  await furnish(world);
  await world.ok(SHOP, 'demo-business', '/knowledge/sources', { body: { source: 'fees', title: 'Fees of 2026', name: 'fees.png', data: PICTURE.toString('base64') } });
  for (let tries = 0; !(await world.ok(SHOP, 'demo-auditor', '/knowledge/sources/fees')).source.waits; tries += 1) {
    assert.ok(tries < 400, 'the picture was not read');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const session = await talk(world, SHOP, 'cust-1', 'track my order DS-90001, I live at 5 Palmstreet');
  await talk(world, SHOP, 'cust-1', 'return my order');
  await talk(world, HOTEL, 'guest-7', 'I live at 9 Hotelstreet');
  // The figures are folded in the background, and are kept under one name in two ways.
  await world.raw.kv.set(scope, 'control.figures', 'a', { until: 1 });
  await world.raw.documents.put(scope, 'control.figures', 'a', { turns: 1 });
  await world.ok(SHOP, 'demo-privacy', '/data-requests', { body: { subjectId: 'cust-1', type: 'access', channel: 'web' } });
  const { key } = await world.ok(SHOP, 'demo-security', '/keys', { body: { name: 'website', roles: ['service'] } });
  return { key, session };
}

const whole = (files: readonly TarFile[]): string => files.filter(({ path }) => !path.startsWith('originals/0')).map(({ bytes }) => new TextDecoder().decode(bytes)).join('\n');
const keysOf = async (world: AdminWorld): Promise<string> => JSON.stringify(await world.server.modules.trust.ledger.publicKeys());

/** What the store itself has of the tenant, group by group: it is asked directly, and not through what makes the archive. */
async function stored({ raw }: Leaver): Promise<Map<string, unknown[]>> {
  const found = new Map<string, unknown[]>();
  for (const kind of ['kv', 'documents'] as const) for (const name of (await raw.holdings.list(scope, kind, { limit: 1000 })).items) {
    const items = kind === 'kv' ? await raw.kv.list(scope, name, { limit: 1000 }) : await raw.documents.query(scope, name, { limit: 1000 });
    assert.equal(items.cursor, undefined, name);
    found.set(`${kind}/${name}`, [...items.items]);
  }
  for (const name of (await raw.holdings.list(scope, 'events', { limit: 1000 })).items) found.set(`events/${name}`, [...await raw.events.read(scope, name, { afterSequence: 0, limit: 1000 })]);
  return found;
}

test('the archive of a tenant holds all the platform keeps of it, says what it leaves out, and verifies offline', LONG, async (t) => {
  const world = await leaver(t);
  const { key, session } = await lived(world);
  const change = await world.agreed();
  const there = await stored(world);
  const answer = await world.fetch('demo-admin', change);
  assert.equal(answer.status, 200, answer.text.slice(0, 300));
  assert.match(String(answer.headers['content-disposition']), /^attachment; filename="demo-shop-archive-\d{4}-\d{2}-\d{2}\.tar"$/);
  const files = await opened(answer.bytes);
  const { about, tenantId, kind } = jsonOf(files, 'manifest.json');
  assert.deepEqual([kind, tenantId, about.change, about.notKnown], ['tenant-archive', SHOP, change, []]);

  await t.test('whatever the store has of the tenant is in it, or named among what is left out with a reason', () => {
    const left = new Map<string, string>(about.leftOut.map(({ name, why }: { name: string; why: string }) => [name, why]));
    let taken = 0;
    for (const [place, items] of there) {
      const name = place.slice(place.indexOf('/') + 1);
      const fate = fateOf(name);
      assert.notEqual(fate.to, 'unknown', name);
      if (fate.to === 'left') assert.ok((left.get(name) ?? '').length > 20, `${name} is left out and not named`);
      if (fate.to !== 'data') continue;
      taken += items.length;
      assert.equal(linesOf(files, `data/${place}`).length, items.length, place);
    }
    assert.ok(taken > 50, String(taken));
    for (const name of ['identity.assignments', 'policy.changes', 'trust.requests', 'trust.consent.versions', 'actions.connectors', 'knowledge.answers', 'runtime.runs']) assert.ok(files.some(({ path }) => path.split('/')[2] === name), name);
    for (const kind of ['kv', 'documents']) assert.ok(linesOf(files, `data/${kind}/control.figures`).length > 0, 'one name for two things, each with a place of its own');
    const turns = linesOf(files, 'data/turns');
    assert.ok(turns.length > 0 && JSON.stringify(turns).includes(sessionName(cryptoRegistry, SHOP, session)), 'the conversations');
    assert.deepEqual(jsonOf(files, 'tenant.json').id, SHOP);
    assert.equal(jsonOf(files, 'configuration.json').manifest.tenantId, SHOP, 'the bundle that can be put in force again');
    const ledger = (there.get('events/trust.ledger') as unknown[]).length;
    assert.ok(ledger > 20 && linesOf(files, 'ledger').length >= ledger, 'the whole ledger');
    assert.match(whole(files), /taken back within 21 days/, 'the text of its documents');
  });

  await t.test('the originals of its documents are in it byte for byte, with what they are', () => {
    const index = jsonOf(files, 'originals/index.json');
    assert.deepEqual(index.map(({ source, title, bytes }: any) => [source, title, bytes]), [['fees', 'Fees of 2026', PICTURE.length]]);
    assert.ok(PICTURE.equals(files.find(({ path }) => path === index[0].path)?.bytes ?? new Uint8Array()));
    assert.equal(about.originals, 1);
  });

  await t.test('nothing of another tenant is in it, and nothing with which somebody could act', async () => {
    const text = whole(files);
    for (const foreign of [HOTEL, 'guest-7', 'Hotelstreet']) assert.equal(text.includes(foreign), false, foreign);
    assert.equal(text.includes(SECRET) || text.includes(key), false, 'the value of a secret, or a key');
    assert.ok(text.includes('env:demo-shop_KEY'), 'the name of the place where it is kept is not a secret');
    const digests = JSON.stringify(there.get('kv/identity.api-keys')).match(/"value":"[^"]{40,}"/g) ?? [];
    assert.ok(digests.length > 0);
    for (const digest of digests) assert.equal(text.includes(digest.slice(9, -1)), false, 'the digest of a key');
    assert.equal(/"(?:token|secret|password)":"(?!\[left out\])/.test(text), false);
  });

  await t.test('the offline tool accepts it, and no other version of it', async () => {
    const verify = offline(t);
    const check = (bytes: Uint8Array) => verify({ 'archive.tar': bytes, 'keys.json': keys }, 'archive.tar', '--keys', 'keys.json');
    const keys = await keysOf(world);
    const good = check(answer.bytes);
    assert.equal(good.status, 0, good.output);
    assert.match(good.output, /VERIFIED tenant-archive of demo-shop/);
    const changed = (path: string, change: (text: string) => string) => packed(files.map((file) => (file.path === path ? { path, bytes: new TextEncoder().encode(change(textOf(files, path))) } : file)));
    const cases: Readonly<Record<string, readonly [Buffer, RegExp]>> = {
      'a changed record': [changed('data/documents/trust.requests/000001.jsonl', (text) => text.replace('cust-1', 'cust-2')), /file_changed: data\/documents\/trust\.requests/],
      'a missing original': [packed(files.filter(({ path }) => path !== 'originals/000001')), /file_missing: originals\/000001/],
      'a paper added': [packed([{ path: 'note.txt', bytes: new TextEncoder().encode('All is well.') }, ...files]), /file_added: note\.txt/],
    };
    for (const [name, [bytes, why]] of Object.entries(cases)) {
      const refused = check(bytes);
      assert.equal(refused.status, 1, `${name}: ${refused.output}`);
      assert.match(refused.output, why, name);
    }
  });
});

test('an archive takes two people, and is for the one who asked for it, for a day', LONG, async (t) => {
  const world = await leaver(t);
  const asks = (who: string) => world.ask(SHOP, who, '/archive/changes', { body: { reason: 'the contract ends' } });
  for (const who of ['demo-auditor', 'demo-privacy', 'demo-engineer']) assert.equal((await asks(who)).status, 403, who);
  const { change } = await world.ok(SHOP, 'demo-admin', '/archive/changes', { body: { reason: 'the contract ends' } });
  const code = async (who: string, id: string): Promise<string> => (await world.fetch(who, id)).json.error.code;
  assert.equal(await code('demo-admin', change.id), ErrorCodes.CONFLICT, 'nobody agreed yet');
  // Not by the person who asked, and not by one who does not answer for privacy.
  for (const who of ['demo-admin', 'demo-risk']) assert.equal((await world.ask(SHOP, who, `/changes/${change.id}/decision`, { body: { approve: true } })).status, 403, who);
  await world.decide(SHOP, 'demo-admin', 'demo-privacy', change.id);
  assert.equal(await code('demo-admin-2', change.id), ErrorCodes.FORBIDDEN, 'another administrator');
  assert.equal(await code('demo-admin', 'no-such-request'), ErrorCodes.NOT_FOUND);
  // An agreement to something else is not an agreement to this.
  const { change: other } = await world.ok(SHOP, 'demo-privacy', '/retention/changes', { body: { rules: { ledger: 2000 }, reason: 'longer' } });
  await world.decide(SHOP, 'demo-privacy', 'demo-risk', other.id);
  assert.equal(await code('demo-admin', other.id), ErrorCodes.NOT_FOUND);
  world.wait(23 * HOUR);
  for (const time of ['once', 'and again, if the connection broke']) assert.equal((await world.fetch('demo-admin', change.id)).status, 200, time);
  world.wait(2 * HOUR);
  assert.equal(await code('demo-admin', change.id), ErrorCodes.CONFLICT, 'the day is over');
});

test('an archive is on record before its end is given out, and without the record nobody gets a whole one', LONG, async (t) => {
  const world = await leaver(t);
  const change = await world.agreed();
  assert.equal((await world.fetch('demo-admin', change)).status, 200);
  const [made, ...more] = await world.ledger(SHOP, 'tenant.archive.created') as { data: JsonObject }[];
  assert.equal(more.length, 0);
  assert.deepEqual([made?.data['change'], typeof made?.data['files'], JSON.stringify(made).includes('leftOut')], [change, 'number', false]);
  world.before((call, args) => {
    if (call === 'events.append' && JSON.stringify(args).includes('tenant.archive.created')) throw new Error('the ledger cannot be written');
  });
  await assert.rejects(world.fetch('demo-admin', change).then(({ status, bytes }) => (status === 200 ? opened(bytes) : Promise.reject(new Error(String(status))))));
  world.before(undefined);
  assert.equal((await world.ledger(SHOP, 'tenant.archive.created')).length, 1);
  assert.equal((await world.fetch('demo-admin', change)).status, 200, 'the next one is made');
});

test('a turn that still runs is not in the archive, and the archive says so', LONG, async (t) => {
  const world = await leaver(t);
  await world.raw.events.append(scope, 'runtime.turn.running', [{ type: 'turn.started', data: { text: 'I live at 5 Halfwaystreet' } }]);
  await world.raw.kv.set(scope, 'something.new', 'a', { b: 1 });
  await world.raw.kv.set(scope, 'model.usage', 'odd', { deeper: [{ token: 'worth-something' }] });
  const files = await opened((await world.fetch('demo-admin', await world.agreed())).bytes);
  const { about } = jsonOf(files, 'manifest.json');
  assert.deepEqual([about.runningTurnsLeftOut, about.notKnown, whole(files).includes('Halfwaystreet')], [1, ['something.new'], false]);
  assert.deepEqual(linesOf(files, 'data/kv/model.usage').find(({ key }) => key === 'odd').value, { deeper: [{ token: '[left out]' }] }, 'whatever is called a secret stays behind');
});

test('a large tenant is read a page at a time, and its archive leaves in pieces', LONG, async (t) => {
  const world = await leaver(t);
  const words = 'x'.repeat(20_000);
  for (let n = 0; n < 1500; n += 1) await world.raw.kv.set(scope, 'model.usage', `large-${String(n).padStart(5, '0')}`, { words });
  const change = await world.agreed();
  let most = 0;
  world.before((call, [, name, options]) => {
    if (call === 'kv.list' && name === 'model.usage') most = Math.max(most, (options as { limit?: number } | undefined)?.limit ?? Infinity);
  });
  const files = await opened((await world.fetch('demo-admin', change)).bytes);
  assert.ok(most > 0 && most <= 50, String(most));
  const usage = files.filter(({ path }) => path.startsWith('data/kv/model.usage/'));
  assert.ok(usage.length >= 7, String(usage.length));
  assert.ok(files.every(({ bytes }) => bytes.byteLength <= 4 * 1024 * 1024 + 30_000));
  assert.equal(linesOf(files, 'data/kv/model.usage').length, 1500);
});
