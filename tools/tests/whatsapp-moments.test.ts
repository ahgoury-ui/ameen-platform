/** A message by WhatsApp whose work ends in the middle: the store fails once, or the process stops, at every single write. Whoever goes on with it says what was done. Decision 0124. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tenantScope, withTenant, type JsonObject } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import type { SimulatedPhone } from '../lib/whatsapp-simulator.mjs';
import { QUEUES, watched, type Before } from './admin-helpers.js';
import { HOUR, SHOP, lines, said, type Lines } from './whatsapp-kit.js';

const scope = tenantScope(SHOP);
const QUEUE = 'server.whatsapp.lines';
const WRITES = /\.(set|put|delete|increment|append|trim|enqueue|complete|fail)$/;
const GONE = new Error('the store is gone');
const OLD = /That button belongs to an earlier question/;

interface Place extends Lines {
  before(run: Before | undefined): void;
  /** Looks at the line until nothing is left of it, as the jobs would. */
  drive(line: string): Promise<void>;
  /** Another process takes the place of one that stopped. */
  another(): void;
  /** Whether messages are looked at by themselves, as they come. */
  auto: boolean;
}
interface Kind {
  readonly name: string;
  readonly settings?: Record<string, unknown>;
  begin?(world: Place): Promise<unknown>;
  /** What was before the message. */
  before(world: Place, phone: SimulatedPhone): Promise<unknown>;
  act(world: Place, phone: SimulatedPhone, id: string): Promise<{ readonly status: number }>;
  /** What is true when it was done once. */
  done?(world: Place, phone: SimulatedPhone, line: string): Promise<unknown>;
}

interface Got {
  readonly text: string;
  readonly call: string;
  readonly executed: number;
  readonly lost: number;
}
/**
 * Whether the customer was told what was done. Where the channel itself stopped, that is the very
 * answer they would have had, or a message of it is on record as not known to have arrived. Where the
 * turn stopped, the engine says how far it came, or that this is not known.
 */
function isTold(got: Got, wanted: Got): boolean {
  if (got.executed === wanted.executed && (got.text === wanted.text || (got.lost === 1 && wanted.text.includes(got.text)))) return true;
  if (got.text === '' || /server\.(whatsapp|rate)/.test(got.call)) return false;
  // The system had done it, and what is missing is the record of that: the customer is told all the same.
  if (got.executed < wanted.executed) return !got.text.includes('Status: cancelled') || /trust\.(receipts|ledger)$/.test(got.call);
  return wanted.executed === 0 || /Status: cancelled|not known whether/.test(got.text);
}

/** Without the worker: the test itself takes the place of its jobs, so that it knows when a process has stopped. */
async function place(t: TestContext, kind: Kind): Promise<Place> {
  let run: Before | undefined;
  const between = watched((call, args) => {
    if (call === 'tenants.list') return { instead: { items: [] } };
    const answer = run?.(call, args);
    if (call === 'jobs.enqueue' && args[1]?.queue === QUEUE && world.auto) setTimeout(() => void world.drive(`line:whatsapp:${args[1].payload.line}`).catch(() => undefined), 5);
    return answer;
  });
  const world = { auto: true, another: () => undefined, before: (next: Before | undefined) => void (run = next) } as { -readonly [K in keyof Place]: Place[K] };
  Object.assign(world, await lines(t, {
    ...(kind.settings ? { settings: kind.settings } : {}),
    wrapStore: (store: StoreAdapter) => {
      const all = between(store);
      return { ...all, platform: { ...all.platform, leaseJobs: async () => [] } };
    },
  }));
  world.drive = async (line) => {
    for (let n = 0; n < 60; n += 1) {
      const ran = await withTenant(world.tenant, () => world.server.modules.whatsapp.run(scope, line.slice('line:whatsapp:'.length))).catch(() => 'failed' as const);
      if (ran === 'done') return;
      if (ran === 'failed') world.another();
      if (world.auto) await new Promise((resolve) => setTimeout(resolve, 10));
      else await world.later(ran === 'busy' ? 60_000 : 6000);
    }
    assert.fail('it never ends');
  };
  await kind.begin?.(world);
  return world;
}

const CANCEL = 'orders.cancel_order';
const executed = async (world: Place): Promise<number> => (await world.outcomes(SHOP, CANCEL)).filter((one) => one === 'executed').length;
const asked = async (world: Place, phone: SimulatedPhone): Promise<void> => {
  await world.enter(phone, 'cust-1');
  const question = (await world.write(phone, 'cancel order DS-20417')).at(-1);
  assert.equal(question?.kind, 'buttons', question?.text);
};
const signedIn = async (world: Place, line: string): Promise<boolean> => ((await world.server.modules.store.storage.kv.get<JsonObject>(scope, 'server.whatsapp.people', line.slice(14)))?.value as any)?.signedIn !== undefined;

const KINDS: readonly Kind[] = [
  { name: 'the button that confirms', before: asked, act: (_world, phone, id) => phone.tap('Confirm', undefined, { id }) },
  { name: 'a typed yes', before: asked, act: ({ later }, phone, id) => later(2000).then(() => phone.say('yes', { id })) },
  {
    name: 'the button of a consent', settings: { requiredConsent: ['service'] },
    async begin({ server }) {
      const { consent } = server.modules.trust;
      const actor = { kind: 'staff', id: 'demo-admin' } as const;
      await consent.draftVersion(scope, { purpose: 'service', version: '1', texts: { en: 'We use your orders.', ar: 'نستخدم طلباتك.' }, actor });
      await consent.activateVersion(scope, { purpose: 'service', version: '1', actor });
    },
    before: (world, phone) => world.write(phone, 'hello'),
    act: (_world, phone, id) => phone.tap('I agree', undefined, { id }),
    done: async ({ server }, _phone, subjectId) => assert.equal((await server.modules.trust.consent.check(scope, { subjectId, purpose: 'service' })).granted, true),
  },
  {
    name: 'a choice of a list', begin: (world) => world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 }),
    before: async (world, phone) => assert.equal((await world.write(phone, 'I want to speak to a person')).at(-1)?.kind, 'list'),
    act: (_world, phone, id) => phone.tap('I no longer need a person', undefined, { id }),
  },
  {
    name: 'a request for a person', begin: (world) => world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 }),
    before: async (world, phone) => void (await world.write(phone, 'hello')),
    act: (_world, phone, id) => phone.say('I want to speak to a person', { id }),
  },
  {
    name: 'the digits of a sign-in',
    async before(world, phone) {
      const link = String((await world.write(phone, 'where is my order DS-20417')).at(-1)?.url);
      digits.set(phone, await world.digitsOf(link, 'cust-1'));
    },
    act: (_world, phone, id) => phone.say(String(digits.get(phone)), { id }),
    done: async (world, _phone, line) => assert.equal(await signedIn(world, line), true),
  },
  {
    name: 'the end of a sign-in', before: (world, phone) => world.enter(phone, 'cust-1'),
    act: (_world, phone, id) => phone.say('sign out', { id }),
    done: async (world, _phone, line) => assert.equal(await signedIn(world, line), false),
  },
];
const digits = new Map<SimulatedPhone, string>();

for (const [at, kind] of KINDS.entries()) {
  test(`${kind.name}: when the store fails once, or the process stops, at any write of it, the customer is still told what was done, and it is done once`, { timeout: 15 * 60_000 }, async (t) => {
    const world = await place(t, kind);
    let count = 0;
    /** One message, with the store gone at one write of it: for that write, or from then on until another process goes on. */
    async function one(gone: number, how: 'fails' | 'stops'): Promise<Got & { readonly writes: number }> {
      count += 1;
      const phone = world.simulator.phone(`9715${at}${String(count).padStart(6, '0')}`);
      const line = await world.lineOf(phone.number);
      // What one customer may have cancelled in a day is limited.
      await world.later(25 * HOUR);
      await kind.before(world, phone);
      await world.later(5000);
      const [had, before, lost] = [phone.received.length, await executed(world), (await world.ledger(SHOP, 'whatsapp.message.not_sent')).length];
      let [writes, dead, call]: [number, boolean, string] = [0, false, 'none'];
      world.auto = false;
      world.another = () => void (dead = false);
      world.before((name, args) => {
        if (dead) throw GONE;
        if (!WRITES.test(name) || (writes += 1) !== gone) return;
        call = `${name} ${typeof args[1] === 'string' ? args[1] : args[1]?.queue}`;
        dead = how === 'stops';
        throw GONE;
      });
      const id = `wamid.${phone.number}`;
      // The provider brings it again until somebody took it.
      for (let n = 0; (await kind.act(world, phone, id)).status !== 200; n += 1, world.another()) assert.ok(n < 5);
      await world.drive(line);
      world.before(undefined);
      await world.simulator.settled();
      world.auto = true;
      // How many others wait is another number each time.
      const text = said(phone.received.slice(had)).replace(/ [^.]* waited longer.*$/m, '');
      assert.doesNotMatch(text, OLD, `${how} at write ${gone}, ${call}`);
      await kind.done?.(world, phone, line);
      return { text, writes, call, executed: (await executed(world)) - before, lost: (await world.ledger(SHOP, 'whatsapp.message.not_sent')).length - lost };
    }
    const wanted = await one(0, 'fails');
    assert.ok(wanted.text !== '' && wanted.writes > 5, JSON.stringify(wanted));
    t.diagnostic(`${wanted.writes} writes, and then: ${wanted.text}`);
    const wrong: string[] = [];
    for (const how of ['fails', 'stops'] as const) {
      for (let gone = 1; gone <= wanted.writes; gone += 1) {
        const got = await one(gone, how).catch((error: Error) => ({ text: error.message.replace(/\s+/g, ' '), call: 'server.whatsapp?', executed: wanted.executed, lost: 0 }));
        world.before(undefined);
        world.auto = true;
        if (isTold(got, wanted)) continue;
        wrong.push(`${how} at ${gone}, ${got.call}: ${got.executed} done, ${got.lost} lost: ${got.text}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
}

/** One message whose process stops at the first write to a place, or its `nth`, and is taken up `after` so long. */
async function takenUp(world: Place, phone: SimulatedPhone, act: () => Promise<{ readonly status: number }>, stopsAt: { readonly place: string; readonly nth?: number }, after: number, meanwhile: () => Promise<unknown> = async () => undefined): Promise<string> {
  const line = await world.lineOf(phone.number);
  const had = phone.received.length;
  let [seen, dead] = [0, false];
  world.auto = false;
  assert.equal((await act()).status, 200);
  world.before((call, args) => {
    if (dead || (WRITES.test(call) && args[1] === stopsAt.place && (seen += 1) === (stopsAt.nth ?? 1))) throw ((dead = true), GONE);
  });
  await assert.rejects(withTenant(world.tenant, () => world.server.modules.whatsapp.run(scope, line.slice('line:whatsapp:'.length))));
  world.before(undefined);
  await meanwhile();
  await world.later(after);
  await world.drive(line);
  world.auto = true;
  await world.simulator.settled();
  return said(phone.received.slice(had));
}

test('a message that was begun with while somebody was signed in, and is taken up when that is over, is not begun again for whoever has the telephone then: they are told that what became of it is not known here', async (t) => {
  const world = await place(t, KINDS[0] as Kind);
  const phone = world.simulator.phone('971500000001');
  await asked(world, phone);
  // The second write to the inbox is that of the answer: by then the order is cancelled.
  const text = await takenUp(world, phone, () => phone.tap('Confirm'), { place: 'server.whatsapp.inbox', nth: 2 }, 2 * HOUR);
  assert.equal(await executed(world), 1);
  assert.match(text, /Your sign-in ended before I could answer your last message\. I cannot say here what became of it/);
  assert.doesNotMatch(text, /earlier question|DS-20417|cancelled/);
});

test('a message that was begun with is ended before any other of the line, also one that was written earlier and came later', async (t) => {
  const world = await place(t, KINDS[0] as Kind);
  const phone = world.simulator.phone('971500000001');
  await asked(world, phone);
  const at = world.now();
  // The other was on its way since before. Its answer would take the buttons away.
  const text = await takenUp(world, phone, () => phone.tap('Confirm', undefined, { at }), { place: 'server.whatsapp.inbox', nth: 2 }, 15 * 60_000, () => phone.say('hello', { at: at - 30_000 }));
  assert.equal(await executed(world), 1);
  assert.match(text, /Status: cancelled/);
  assert.doesNotMatch(text, OLD);
});

test('the digits of a sign-in are never a message to the assistant, also when they are taken up after their time', async (t) => {
  const world = await place(t, KINDS[0] as Kind);
  const phone = world.simulator.phone('971500000001');
  const typed = await world.digitsOf(String((await world.write(phone, 'where is my order DS-20417')).at(-1)?.url), 'cust-1');
  const turns = (await world.ledger(SHOP, 'runtime.turn.completed')).length;
  assert.match(await takenUp(world, phone, () => phone.say(typed), { place: 'server.whatsapp.people' }, 15 * 60_000), /Those digits cannot be used any more, and nobody was signed in/);
  assert.equal((await world.ledger(SHOP, 'runtime.turn.completed')).length, turns);
});
