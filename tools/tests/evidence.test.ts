/** Signed evidence for auditors, made by a running server for a demo tenant and checked by the offline tool, which has nothing but the files. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry, tenantScope, type JsonObject } from '@ameen/kernel';
import { subjectDigest } from '@ameen/trust';
import { adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';
import { jsonOf, linesOf, offline, opened, packed, textOf } from './parcel-kit.js';

const BANK = 'demo-bank';
const DAY = 86_400_000;
const day = (at: number): string => new Date(at).toISOString().slice(0, 10);
const LONG = { timeout: 5 * 60_000 };

interface Audited extends AdminWorld {
  wait(ms: number): void;
  before(run: Before | undefined): void;
  now(): number;
  pack(who: string, body?: JsonObject): ReturnType<AdminWorld['ask']>;
}

async function audited(t: TestContext, tenants: Parameters<typeof adminWorld>[1] & object = {}): Promise<Audited> {
  let ahead = 0;
  let run: Before | undefined;
  const now = (): number => Date.now() + ahead;
  const claims = () => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 600 });
  const world = await adminWorld(t, { tenants: [BANK, 'demo-shop'], claims, ...tenants, server: { clock: { now }, wrapStore: watched((call, args) => run?.(call, args)) } });
  return { ...world, now, wait: (ms) => void (ahead += ms), before: (next) => void (run = next), pack: (who, body = {}) => world.ask(BANK, who, '/evidence/packs', { body: { framework: 'cbuae', from: day(now()), to: day(now()), ...body } }) };
}

/** A customer who asks, agrees and wants to know what is held; and staff who change something with a second person. */
async function aDay(world: Audited, customer: string): Promise<void> {
  const token = world.token(BANK, customer);
  assert.equal((await world.say(BANK, await world.session(BANK, token), 'show my cards', { token })).status, 200);
  const { request } = await world.ok(BANK, 'demo-privacy', '/data-requests', { body: { subjectId: customer, type: 'access', channel: 'web' } });
  await world.ok(BANK, 'demo-privacy', `/data-requests/${request.id}/note`, { body: { text: 'called back at +971 50 123 4567' } });
  await world.ok(BANK, 'demo-privacy', `/data-requests/${request.id}/fulfil`, { body: {} });
}

async function changed(world: Audited): Promise<string> {
  const { version } = (await world.ok(BANK, 'demo-privacy', '/consent/versions', { body: { purpose: 'support', version: `v${world.now()}`, texts: { en: 'May we keep this?', ar: 'هل يجوز لنا حفظ هذا؟' } } })) as { version: { version: string } };
  return (await world.twoPeople(BANK, 'demo-privacy', 'demo-risk', '/consent/changes', { purpose: 'support', version: version.version, reason: 'asked for by sara@example.com' })).id as string;
}

const keysOf = async (world: AdminWorld): Promise<string> => JSON.stringify(await world.server.modules.trust.ledger.publicKeys());
async function exportOf(world: AdminWorld): Promise<string> {
  const lines: string[] = [];
  for await (const line of world.server.modules.trust.ledger.export(tenantScope(BANK))) lines.push(line);
  return `${lines.join('\n')}\n`;
}

test('a pack of evidence of a tenant verifies offline, and one in which a file was changed, removed or added does not', LONG, async (t) => {
  const world = await audited(t);
  const early = await exportOf(world);
  await aDay(world, 'cust-901');
  const answer = await world.pack('demo-auditor');
  assert.equal(answer.status, 200, answer.text.slice(0, 300));
  assert.equal(answer.headers['content-type'], 'application/x-tar');
  assert.match(String(answer.headers['content-disposition']), /^attachment; filename="demo-bank-cbuae-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.tar"$/);
  const verify = offline(t);
  const base = { 'keys.json': await keysOf(world), 'export.jsonl': await exportOf(world) };
  const checked = (bytes: Uint8Array, ...more: string[]) => verify({ ...base, 'pack.tar': bytes }, 'pack.tar', '--keys', 'keys.json', ...more);
  const good = checked(answer.bytes);
  assert.equal(good.status, 0, good.output);
  assert.match(good.output, /VERIFIED evidence of demo-bank.*framework cbuae/);
  assert.match(good.output, /records are masked/);
  const held = checked(answer.bytes, '--against', 'export.jsonl', '--ledger', 'tenant/demo-bank');
  assert.equal(held.status, 0, held.output);
  assert.match(held.output, /every record in it is one of the exported ledger/);

  const lacking = verify({ 'early.jsonl': early }, 'pack.tar', '--keys', 'keys.json', '--against', 'early.jsonl');
  assert.equal(lacking.status, 1, 'records the ledger does not have');
  assert.match(lacking.output, /record_unknown: record \d+ is not in the exported ledger/);

  const files = await opened(answer.bytes);
  const other = (path: string, change: (text: string) => string) => packed(files.map((file) => (file.path === path ? { path, bytes: new TextEncoder().encode(change(textOf(files, path))) } : file)));
  const cases: Readonly<Record<string, readonly [Buffer, RegExp]>> = {
    'a gap taken out of the table': [other('mapping.json', (text) => text.replace('not_met', 'platform')), /file_changed: mapping\.json/],
    'a record that says something else': [other('records/000001.jsonl', (text) => text.replace('receipt', 'receiqt')), /file_changed: records/],
    'a request that is not mentioned': [packed(files.filter(({ path }) => path !== 'data-requests.json')), /file_missing: data-requests\.json/],
    'a paper that came from elsewhere': [packed([...files.slice(0, -2), { path: 'statement.txt', bytes: new TextEncoder().encode('All is well.') }, ...files.slice(-2)]), /file_added: statement\.txt/],
    'cut short': [answer.bytes.subarray(0, answer.bytes.length - 2048), /NOT VERIFIED/],
  };
  for (const [name, [bytes, why]] of Object.entries(cases)) {
    const refused = checked(bytes);
    assert.equal(refused.status, 1, `${name}: ${refused.output}`);
    assert.match(refused.output, why, name);
  }
  const stranger = JSON.stringify([cryptoRegistry.exportPublicKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: JSON.parse(base['keys.json'])[0].kid }).publicKey)]);
  assert.equal(verify({ 'stranger.json': stranger }, 'pack.tar', '--keys', 'stranger.json').status, 1, 'the keys of somebody else');
  assert.equal(checked(answer.bytes, '--ledger', 'tenant/demo-shop').status, 1, 'the pack of another tenant than the one it is taken for');
});

test('a pack holds what an auditor needs, as many records as it counts, its gaps, and nothing by which a person could be known', LONG, async (t) => {
  const world = await audited(t);
  await aDay(world, 'cust-901');
  const change = await changed(world);
  const { trust } = world.server.modules;
  const { version } = (await trust.consent.activeVersion(tenantScope(BANK), 'support')) as { version: string };
  await trust.consent.grant(tenantScope(BANK), { subjectId: 'cust-901', purpose: 'support', version, locale: 'en', channel: 'web' });
  await world.session('demo-shop', world.token('demo-shop', 'cust-901'));
  const answer = await world.pack('demo-risk');
  const files = await opened(answer.bytes);
  const [about] = [jsonOf(files, 'manifest.json').about];
  const records = linesOf(files, 'records');
  assert.equal(records.length, about.records);
  assert.deepEqual([records[0].sequence, records.at(-1).sequence], [about.firstRecord, about.lastRecord]);
  const ledger = (await world.server.modules.trust.ledger.read(tenantScope(BANK), { limit: 1000 })).records;
  const counted = (types: RegExp): number => ledger.filter(({ sequence, kind, body }) => sequence <= about.lastRecord && types.test(kind === 'entry' ? String(body['type']) : kind)).length;
  const controls = jsonOf(files, 'controls.json') as { id: string; recordsInPeriod: number | string }[];
  const figure = (id: string) => controls.find((one) => one.id === id)?.recordsInPeriod;
  assert.equal(figure('K17'), counted(/^dsr\./));
  assert.ok(Number(figure('K17')) >= 2);
  assert.equal(figure('K04'), counted(/^(approval|break_glass)\./));
  assert.match(String(figure('K10')), /platform's own ledger/, 'what is not in here is said not to be');

  const mapping = jsonOf(files, 'mapping.json');
  assert.ok(mapping.gaps.length > 0 && mapping.gaps.length === mapping.standing.fit.not_met);
  assert.equal(mapping.notConfirmedFromTheText.length, mapping.standing.rows - mapping.standing.mark.confirmed);
  assert.match(textOf(files, 'read-me.txt'), /no statement that a requirement is\s+met/);
  const mine = jsonOf(files, 'changes.json').find(({ id }: { id: string }) => id === change);
  assert.deepEqual([mine.maker.id, mine.decision.by.id, mine.status, 'payload' in mine], ['demo-privacy', 'demo-risk', 'applied', false]);
  const requests = jsonOf(files, 'data-requests.json');
  assert.deepEqual([requests.received, requests.open, requests.items[0].type, 'subjectId' in requests.items[0]], [1, 0, 'access', false]);
  assert.equal(jsonOf(files, 'integrity.json').ok, true);
  assert.ok(jsonOf(files, 'models.json').models.length > 0);

  // Anybody can make the digest of a name they guess, so it is not a mask.
  const digest = subjectDigest(cryptoRegistry, BANK, 'cust-901').value;
  assert.ok(JSON.stringify(ledger).includes(digest), 'the ledger itself does name them by it');
  assert.equal(jsonOf(files, 'consent.json').recordsInPeriod['consent.granted'], 1);
  const text = Buffer.from(answer.bytes).toString('utf8');
  const foreign = [...text.matchAll(/.{0,60}demo-shop.{0,60}/g)].map(([found]) => found).filter((found) => !found.includes('https://www.demo-shop.example'));
  assert.deepEqual(foreign, [], 'nothing of another tenant but the made-up site all demo tenants name');
  for (const hidden of ['cust-901', '4567', 'sara@example.com', digest]) assert.equal(text.includes(hidden), false, hidden);
});

test('a pack has the days that were asked for, and only those', LONG, async (t) => {
  const world = await audited(t);
  await world.session(BANK);
  world.wait(3 * DAY);
  await changed(world);
  const second = day(world.now());
  world.wait(3 * DAY);
  await world.session(BANK);
  const files = await opened((await world.pack('demo-auditor', { from: second, to: second })).bytes);
  const records = linesOf(files, 'records');
  const all = (await world.server.modules.trust.ledger.read(tenantScope(BANK), { limit: 1000 })).records;
  assert.deepEqual(records.map(({ sequence }) => sequence), all.filter(({ recordedAt }) => recordedAt.startsWith(second)).map(({ sequence }) => sequence));
  assert.ok(records.length > 0 && records.length < all.length - 2);
  const none = await opened((await world.pack('demo-auditor', { from: day(world.now() - 2 * DAY), to: day(world.now() - 2 * DAY) })).bytes);
  assert.equal(linesOf(none, 'records').length, 0);
  for (const [from, to] of [['2026-02-30', '2026-03-01'], ['today', 'today'], [day(world.now()), second], ['2020-01-01', '2021-12-31'], [day(world.now() + 2 * DAY), day(world.now() + 3 * DAY)]] as const) assert.equal((await world.pack('demo-auditor', { from, to })).status, 400, `${from} ${to}`);
  assert.equal((await world.pack('demo-auditor', { framework: 'nothing' })).status, 404);
});

test('that a pack was made is on record and in the list, and what is not on record is not given out', LONG, async (t) => {
  const world = await audited(t);
  const made = await world.pack('demo-auditor');
  assert.equal(made.status, 200);
  const [entry] = await world.ledger(BANK, 'evidence.pack.created');
  const { items } = await world.ok(BANK, 'demo-privacy', '/evidence/packs');
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].digest, items[0].madeBy.id, items[0].framework], [entry?.data['digest'], 'demo-auditor', 'cbuae']);
  for (const who of ['demo-privacy', 'demo-security', 'demo-engineer', 'demo-business', 'demo-operations']) assert.equal((await world.pack(who)).status, 403, who);

  world.before((call, args) => {
    if (call === 'events.append' && JSON.stringify(args).includes('evidence.pack.created')) throw new Error('the ledger takes nothing');
  });
  await assert.rejects(world.pack('demo-auditor'), /cut off|aborted|hang up|ECONNRESET/);
  world.before(undefined);
  assert.deepEqual((await world.ok(BANK, 'demo-auditor', '/evidence/packs')).items.map(({ state, digest }: JsonObject) => [state, typeof digest]), [['broken_off', 'undefined'], ['created', 'string']]);
  assert.equal((await world.pack('demo-auditor')).status, 200, 'the next one is not kept out by the one that failed');
});

test('without the tables a server starts, says that there are none, and makes no pack', LONG, async (t) => {
  const world = await audited(t, { config: { evidence: { directory: './no-such-directory' } } });
  assert.ok(world.log.some(({ event }) => event === 'evidence.frameworks.none'));
  assert.deepEqual((await world.ok(BANK, 'demo-auditor', '/evidence/frameworks')).items, []);
  assert.equal((await world.pack('demo-auditor')).status, 404);
});
