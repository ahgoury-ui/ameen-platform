/** What leaves as a file is on record before its first byte, and how it ended is on record too: for a pack of evidence and for the archive of a tenant, which holds the data of all its customers. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import type { Answer } from '../lib/http-client.mjs';
import { adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';
import { opened } from './parcel-kit.js';

const SHOP = 'demo-shop';
const LONG = { timeout: 5 * 60_000 };
const today = new Date().toISOString().slice(0, 10);

interface Way {
  readonly name: string;
  readonly type: string;
  readonly who: string;
  readonly path: string;
  /** What the first entry says of what was asked for. */
  readonly asked: JsonObject;
  body(world: AdminWorld): Promise<JsonObject>;
}
const PERIOD = { framework: 'gdpr', from: today, to: today };
let change = '';
const WAYS: readonly Way[] = [
  { name: 'a pack of evidence', type: 'evidence.pack', who: 'demo-auditor', path: '/evidence/packs', asked: PERIOD, body: async () => PERIOD },
  { name: 'an archive', type: 'tenant.archive', who: 'demo-admin', path: '/archive', get asked() { return { change }; }, body: async (world) => ({ change: (change = (await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/archive/changes', {})).id as string) }) },
];

async function world(t: TestContext): Promise<{ readonly world: AdminWorld; before(run: Before | undefined): void; entries(way: Way): Promise<readonly { readonly type: string; readonly data: JsonObject }[]>; states(): Promise<readonly string[]> }> {
  let run: Before | undefined;
  const made = await adminWorld(t, { tenants: [SHOP], server: { wrapStore: watched((call, args) => run?.(call, args)) } });
  return {
    world: made, before: (next) => void (run = next),
    entries: async ({ type }) => (await made.ledger(SHOP)).filter((entry) => entry.type.startsWith(`${type}.`)),
    states: async () => (await made.ok(SHOP, 'demo-auditor', '/evidence/packs')).items.map(({ state }: { state: string }) => state),
  };
}
const refusing = (type: string): Before => (call, args) => {
  if (call === 'events.append' && JSON.stringify(args).includes(`"${type}"`)) throw new Error('the ledger takes nothing');
  return undefined;
};
const endings = (entries: readonly { readonly type: string }[], { type }: Way): string[] => entries.map((entry) => entry.type.slice(type.length + 1));

for (const way of WAYS) {
  test(`${way.name}: nothing is sent before it is on record who takes what, and nothing at all when that cannot be written`, LONG, async (t) => {
    const { world: w, before, entries, states } = await world(t);
    const body = await way.body(w);
    before(refusing(`${way.type}.started`));
    const refused = await w.ask(SHOP, way.who, way.path, { body });
    assert.deepEqual([refused.status, refused.json.error.code, refused.headers['content-type']?.startsWith('application/json')], [503, 'unavailable', true]);
    before(undefined);
    assert.deepEqual([await entries(way), await states()], [[], []]);

    let atFirstByte: Promise<readonly { readonly type: string; readonly data: JsonObject }[]> | undefined;
    const answer = await w.ask(SHOP, way.who, way.path, { body, enough: () => { atFirstByte ??= entries(way); return false; } });
    assert.equal(answer.status, 200);
    const [first] = await (atFirstByte as NonNullable<typeof atFirstByte>);
    assert.equal(first?.type, `${way.type}.started`);
    for (const [name, value] of Object.entries(way.asked)) assert.equal(first?.data[name], value, name);
    const all = await entries(way);
    assert.deepEqual(endings(all, way), ['started', 'created']);
    assert.ok(typeof all[1]?.data['digest'] === 'string' && all[0]?.data['id'] === all[1]?.data['id'] && String(all[0]?.data['id']).length > 10, 'the two belong together');
  });

  test(`${way.name}: a reader who goes away and a file that failed are on record as such, and the next one is made`, LONG, async (t) => {
    const { world: w, before, entries, states } = await world(t);
    const body = await way.body(w);
    // The server is held in the store until the reader has gone and the test has looked: where it reads the documents, or, if it has not come
    // that far when the reader has its first bytes, at the next thing it does there, be that reading on or writing down that the reader went.
    // Held at the documents alone, a server that sees the reader go before it reads them would end the file at once, and the one asked for next would be made.
    let go = (): void => undefined;
    const gone = new Promise<void>((resolve) => (go = resolve));
    let [begun, taken, held] = [false, false, false];
    before(async (call, args) => {
      begun ||= call === 'events.append' && JSON.stringify(args).includes(`${way.type}.started`);
      if (begun && !held && (call === 'documents.query' || (taken && /^(events|documents)\./.test(call)))) {
        held = true;
        await gone;
      }
      return undefined;
    });
    const some: Answer = await w.ask(SHOP, way.who, way.path, { body, enough: (sofar) => (taken ||= sofar.length > 0) });
    assert.deepEqual([some.status, some.cut, some.bytes.length > 0], [200, true, true]);
    // Meanwhile nobody else gets a second one of this tenant.
    const second = await w.ask(SHOP, way.who, way.path, { body });
    assert.deepEqual([second.status, second.json.error.reason], [409, 'file_being_made']);
    assert.match(second.json.error.detail, /another file of this tenant is being made/);
    assert.match(second.json.error.detail, /another file of this tenant is being made/);
    assert.equal(endings(await entries(way), way).length, 1, 'one that was started and has no end can be seen');
    before(undefined);
    go();
    const wait = async (count: number): Promise<readonly { readonly type: string; readonly data: JsonObject }[]> => {
      for (let tries = 0; ; tries += 1) {
        const now = await entries(way);
        if (now.length >= count || tries > 200) return now;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    const broken = await wait(2);
    assert.deepEqual([...endings(broken, way), broken[1]?.data['reason']], ['started', 'broken_off', 'reader_gone']);
    assert.equal(broken[0]?.data['id'], broken[1]?.data['id']);

    before(refusing(`${way.type}.created`));
    const cut = await w.ask(SHOP, way.who, way.path, { body, enough: () => false });
    assert.equal(cut.cut, true, 'without the closing entry the connection breaks off');
    await assert.rejects(opened(cut.bytes).then((files) => assert.ok(files.some(({ path }) => path === 'manifest.json'))));
    before(undefined);
    const failed = await wait(4);
    assert.deepEqual([...endings(failed, way).slice(2), failed[3]?.data['reason']], ['started', 'broken_off', 'failed']);
    assert.equal((await w.ask(SHOP, way.who, way.path, { body })).status, 200);
    assert.deepEqual(endings(await entries(way), way).slice(4), ['started', 'created']);
    if (way.type === 'evidence.pack') assert.deepEqual(await states(), ['created', 'broken_off', 'broken_off']);
  });
}

test('a pack whose server stopped half-way stays on the list as one that was begun', LONG, async (t) => {
  const { world: w, before, states } = await world(t);
  const [pack] = WAYS as [Way];
  before((call, args) => {
    const text = JSON.stringify(args);
    if (/evidence\.pack\.(created|broken_off)/.test(text) || (call === 'documents.put' && text.includes('broken_off'))) throw new Error('the server is no more');
    return undefined;
  });
  assert.equal((await w.ask(SHOP, pack.who, pack.path, { body: PERIOD, enough: () => false })).cut, true);
  before(undefined);
  assert.deepEqual(await states(), ['started']);
});
