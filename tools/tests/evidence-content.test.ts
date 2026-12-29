/** What is in a pack of evidence beside the records, and that it says of itself where it ends: what was removed before, what the mask does not find, and what a control does not do. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import type { TarFile } from '@ameen/trust';
import { BANK, DAY, LONG, audited, changed, day, type Audited } from './evidence-kit.js';
import { jsonOf, linesOf, offline, opened, textOf } from './parcel-kit.js';
import { ROOT } from './server-helpers.js';

const RULES = JSON.parse(readFileSync(join(ROOT, 'packs/bank/rules.json'), 'utf8')) as JsonObject;
const packOf = async (world: Audited, body: JsonObject = {}): Promise<{ readonly files: TarFile[]; readonly bytes: Uint8Array }> => {
  const answer = await world.pack('demo-auditor', body);
  assert.equal(answer.status, 200, answer.text.slice(0, 300));
  return { files: await opened(answer.bytes), bytes: answer.bytes };
};
const flat = (text: string): string => text.replace(/\s+/g, ' ');

test('the emergencies of a pack are those of the period, whenever they began: also those looked at in it, and those nobody has looked at', LONG, async (t) => {
  const world = await audited(t);
  const ask = (who: string, path: string, body: JsonObject): Promise<any> => world.ok(BANK, who, path, { body });
  const used = async (version: string): Promise<string> => {
    await ask('demo-risk', '/policies', { content: { ...RULES, version } });
    const { change } = await ask('demo-admin', `/policies/${version}/changes`, { reason: `for ${version}` });
    const { grant } = await ask('demo-admin', '/break-glass', { kind: change.kind, reason: `alone, ${version}`, minutes: 15 });
    await ask('demo-admin', `/break-glass/${grant.id}/use`, { changeId: change.id });
    return grant.id as string;
  };
  const look = (id: string, note: string): Promise<unknown> => ask('demo-risk', `/break-glass/${id}/review`, { justified: note !== 'not needed', note });
  const [forgotten, late, settled] = [await used('forgotten'), await used('late'), await used('settled')];
  const { grant: unused } = await ask('demo-admin', '/break-glass', { kind: 'policy.rule-set', reason: 'opened and not used', minutes: 15 }).catch(async () => ask('demo-admin', '/break-glass', { kind: (await world.ok(BANK, 'demo-risk', '/changes')).items[0].kind, reason: 'opened and not used', minutes: 15 }));
  world.wait(DAY);
  await look(settled, 'seen the next day');
  world.wait(40 * DAY);
  const period = day(world.now());
  await look(late, 'not needed');
  const during = await used('during');
  world.wait(3 * DAY);
  const after = await used('after');
  const { files } = await packOf(world, { from: period, to: period });
  const found = new Map((jsonOf(files, 'break-glass.json') as JsonObject[]).map((grant) => [grant['id'], grant as any]));
  assert.deepEqual([...found.keys()].sort(), [forgotten, late, during].sort(), JSON.stringify({ settled, unused: unused.id, after }));
  assert.deepEqual([found.get(forgotten).review, found.get(forgotten).reviewed, found.get(forgotten).uses, found.get(forgotten).reason], ['due', undefined, 1, 'alone, forgotten']);
  assert.deepEqual([found.get(late).by.id, found.get(late).review, found.get(late).reviewed.by.id, found.get(late).reviewed.justified, found.get(late).reviewed.note], ['demo-admin', 'done', 'demo-risk', false, 'not needed']);
});

test('how long data is kept is in a pack as it is in force, and that nothing was decided is said as well', LONG, async (t) => {
  const world = await audited(t);
  assert.equal(textOf((await packOf(world)).files, 'retention.json'), 'null\n');
  await world.twoPeople(BANK, 'demo-privacy', 'demo-risk', '/retention/changes', { rules: { ledger: 4000, transcripts: 1800 }, reason: 'as the law asks' });
  const kept = jsonOf((await packOf(world)).files, 'retention.json');
  assert.deepEqual([kept.rules.ledger, kept.rules.transcripts], [4000, 1800], JSON.stringify(kept));
});

test('a pack says from when there are records, and whether earlier ones were removed or never written', LONG, async (t) => {
  const world = await audited(t);
  const start = day(world.now());
  await world.session(BANK);
  const before = await packOf(world, { from: day(world.now() - 5 * DAY), to: start });
  const { about: fresh } = jsonOf(before.files, 'manifest.json');
  assert.deepEqual([fresh.recordsSince.slice(0, 10), fresh.earlierRecords], [start, 'none were written']);
  assert.match(flat(textOf(before.files, 'read-me.txt')), /There are records only since .*No earlier ones were written\./);

  world.wait(3 * DAY);
  await changed(world);
  const { ledger } = world.server.modules.trust;
  await (ledger as unknown as { checkpoint?(scope: unknown): Promise<unknown> }).checkpoint?.(tenantScope(BANK));
  world.wait(3 * DAY);
  await world.session(BANK);
  const { removed } = await ledger.purge(tenantScope(BANK), { before: new Date(world.now() - DAY).toISOString() });
  assert.ok(removed > 0);
  const { bytes, files } = await packOf(world, { from: start, to: day(world.now()) });
  const { about } = jsonOf(files, 'manifest.json');
  const [first] = linesOf(files, 'records');
  assert.deepEqual([about.recordsSince, about.earlierRecords, about.firstRecord], [first.recordedAt, 'removed, because the time they are kept for was over', first.sequence]);
  assert.match(flat(textOf(files, 'read-me.txt')), new RegExp(`There are records only since ${first.recordedAt}.*were removed, because the time they are kept for was over`));
  const told = offline(t)({ 'pack.tar': bytes, 'keys.json': JSON.stringify(await ledger.publicKeys()) }, 'pack.tar', '--keys', 'keys.json');
  assert.equal(told.status, 0, told.output);
  assert.match(told.output, /earlierRecords removed/);
  // A period that begins after them is whole.
  world.wait(DAY);
  await world.session(BANK);
  const whole = jsonOf((await packOf(world)).files, 'manifest.json').about;
  assert.deepEqual([whole.recordsSince, whole.earlierRecords], [undefined, undefined]);
});

test('a pack says what the mask does not find, of which day a figure is, and what a control does not do', LONG, async (t) => {
  const world = await audited(t);
  await world.twoPeople(BANK, 'demo-privacy', 'demo-risk', '/retention/changes', { rules: { ledger: 4000 }, reason: 'Mrs Example of 5 Palm Street, sara@example.com, complained' });
  const { files } = await packOf(world);
  const [change] = jsonOf(files, 'changes.json');
  assert.match(change.reason, /Mrs Example of 5 Palm Street, \[email\]/, 'this is what the read-me has to warn of');
  const readMe = flat(textOf(files, 'read-me.txt'));
  assert.match(readMe, /names and postal addresses in it are not recognised/i);
  assert.match(readMe, /open and late are of the day this pack was made/i);
  const rows = jsonOf(files, 'mapping.json').rows as { controls: string[]; limits?: Record<string, string> }[];
  const resting = rows.filter(({ controls }) => controls.includes('K12'));
  assert.ok(resting.length > 0);
  for (const { limits } of resting) assert.match(String(limits?.['K12']), /Names and addresses in free text[^]*switch/);
});

test('that an archive can be fetched is told to whoever asked for it, and for a day', LONG, async (t) => {
  const world = await audited(t);
  const { id } = await world.twoPeople(BANK, 'demo-admin', 'demo-privacy', '/archive/changes', {});
  const until = async (who: string): Promise<unknown> => (await world.ok(BANK, who, '/changes')).items.find((one: JsonObject) => one['id'] === id)?.fetchUntil;
  const end = Date.parse(String(await until('demo-admin')));
  assert.ok(Math.abs(end - world.now() - DAY) < 60_000);
  for (const who of ['demo-privacy', 'demo-risk', 'demo-auditor']) assert.equal(await until(who), undefined, who);
  world.wait(DAY + 1000);
  assert.equal(await until('demo-admin'), undefined);
  assert.equal((await world.ask(BANK, 'demo-admin', '/archive', { body: { change: id } })).status, 409);
});
