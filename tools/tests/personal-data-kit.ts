/** Requests about personal data and the retention of a whole running platform: the same tests on every store. The stores are named by personal-data.test.ts and postgres-personal-data.test.ts. */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry, personKey, tenantScope, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import { QUEUES, adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';

const [SHOP, HOTEL] = ['demo-shop', 'demo-hotel'];
const DAY = 86_400_000;
/** Words only the customer said: nothing about them may stay anywhere, the ledger included. */
const STREET = 'Secretstreet';

/** Where the platform keeps the name of a customer on purpose, and until when: docs/decisions/0113-where-personal-data-is.md. */
const KEPT = /^(ledger|trust\.)/;

export interface Place {
  readonly config: Record<string, unknown>;
  readonly environment?: Record<string, string>;
}
export type OpenPlace = (t: TestContext) => Promise<Place>;

interface Personal extends AdminWorld {
  readonly raw: StoragePort;
  wait(ms: number): void;
  /** Called before every call to the store, when it is set. */
  before(run: Before | undefined): void;
}

async function platform(t: TestContext, open: OpenPlace, { rounds = true }: { readonly rounds?: boolean } = {}): Promise<Personal> {
  const { config, environment = {} } = await open(t);
  let ahead = 0;
  let run: Before | undefined;
  let raw: StoreAdapter | undefined;
  // The rounds of the background go from tenant to tenant: without them they are told of none.
  const between = watched((call, args) => (!rounds && call === 'tenants.list' ? { instead: { items: [] } } : run?.(call, args)));
  const world = await adminWorld(t, {
    tenants: ['demo-shop', 'demo-hotel'], config,
    server: { clock: { now: () => Date.now() + ahead }, environment, wrapStore: (store) => between((raw = store)) },
  });
  return { ...world, raw: (raw as unknown as StoreAdapter).storage, wait: (ms) => void (ahead += ms), before: (next) => void (run = next) };
}

/** Everything the store has of a tenant in its key-value namespaces, its streams, its runs of workflows and its cases, by where it is. It asks the store what there is, and not the modules. */
export async function everything({ raw }: Pick<Personal, 'raw'>, scope: TenantScope): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const namespace of (await raw.holdings.list(scope, 'kv', { limit: 1000 })).items) {
    let cursor: string | undefined;
    do {
      const page = await raw.kv.list(scope, namespace, { limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      for (const { key, value } of page.items) found.set(`${namespace}/${key}`, JSON.stringify([key, value]));
      cursor = page.cursor;
    } while (cursor !== undefined);
  }
  for (const collection of ['runtime.runs', 'runtime.cases']) for (const { id, value } of (await raw.documents.query(scope, collection, { limit: 1000 })).items) found.set(`${collection}/${id}`, JSON.stringify([id, value]));
  for (const stream of (await raw.holdings.list(scope, 'events', { limit: 1000 })).items) {
    const { firstRetained } = await raw.events.bounds(scope, stream);
    const events = await raw.events.read(scope, stream, { afterSequence: firstRetained - 1, limit: 1000 });
    if (events.length > 0) found.set(stream, JSON.stringify([stream, events]));
  }
  return found;
}

/** The places that still name somebody, or hold their words. */
async function traces(world: Personal, tenant: string, customer: string, words: string = STREET): Promise<string[]> {
  const scope = tenantScope(tenant);
  const { trust, facts } = world.server.modules;
  // What is remembered of a decision is written beside the request.
  await facts.settled();
  const digests = [personKey(cryptoRegistry, scope, customer), ...(await trust.persons.known(scope, customer)).digests.map(({ value }) => value)];
  return [...await everything(world, scope)].filter(([place, text]) => text.includes(words) || (!KEPT.test(place) && (text.includes(`"${customer}"`) || digests.some((digest) => text.includes(digest))))).map(([place]) => place).sort();
}

/** One conversation with everything in it: an answer from the tenant's system, a change that was made and one that waits for a yes. */
async function converse(world: Personal, tenant: string, customer: string, street = STREET): Promise<{ readonly session: string; readonly token: string }> {
  const token = world.token(tenant, customer);
  const session = await world.session(tenant, token);
  const say = async (text: string): Promise<any> => {
    const answer = await world.say(tenant, session, text, { token });
    assert.equal(answer.status, 200, answer.text);
    return answer.json;
  };
  await say(`I live at 5 ${street}, where is my order DS-20417?`);
  assert.equal((await say('cancel order DS-20417')).status, 'needs_confirmation');
  await say('yes');
  assert.equal((await say('cancel order DS-20388')).status, 'needs_confirmation');
  return { session, token };
}

async function carryOut(world: Personal, tenant: string, subjectId: string, type: string): Promise<any> {
  const { request } = await world.ok(tenant, 'demo-privacy', '/data-requests', { body: { subjectId, type, channel: 'web' } });
  return world.ok(tenant, 'demo-privacy', `/data-requests/${request.id}/fulfil`, { body: {} });
}

/** Erases without the admin interface, for a test that does it between two calls of a turn. */
async function erase(world: Personal, subjectId: string): Promise<void> {
  const { requests } = world.server.modules.trust;
  const actor = { kind: 'staff' as const, id: 'demo-privacy' };
  const { id } = await requests.open(tenantScope(SHOP), { subjectId, type: 'erasure', channel: 'web', actor });
  await requests.fulfil(tenantScope(SHOP), id, { actor });
}

const RETURN = 'return my order';
const PERSON = `I want to speak to a person about 5 ${STREET}`;
const HOLDING = ['conversations', 'actions', 'decision-facts', 'web-sessions'];
/** People who answer: with them the words of a conversation are kept, and somebody can ask for one. */
const people = (world: Personal): Promise<unknown> => world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES, version: 0 });

function wholeRequest(on: string, open: OpenPlace): void {
  test(`everything about a customer is given out and erased, and nobody else's (${on})`, { timeout: 5 * 60_000 }, async (t) => {
    const world = await platform(t, open);
    await people(world);
    const mine = await converse(world, SHOP, 'cust-1');
    const other = await converse(world, SHOP, 'cust-2', 'Otherstreet');
    await world.session(HOTEL, world.token(HOTEL, 'cust-1'));
    // A workflow of each that waits for an answer, in another conversation.
    for (const customer of ['cust-1', 'cust-2']) {
      const token = world.token(SHOP, customer);
      assert.equal((await world.say(SHOP, await world.session(SHOP, token), RETURN, { token })).json.status, 'needs_input');
      const { status } = (await world.say(SHOP, await world.session(SHOP, token), customer === 'cust-1' ? PERSON : 'I want to speak to a person about 5 Otherstreet', { token })).json;
      assert.equal(status, 'handed_off');
    }
    assert.deepEqual((await traces(world, SHOP, 'nobody', 'neverwritten')), []);

    const given = await carryOut(world, SHOP, 'cust-1', 'access');
    const report = given.data as Record<string, JsonObject[]>;
    for (const name of [...HOLDING, 'model-usage', 'ledger']) assert.ok(Array.isArray(report[name]), `${name}: ${JSON.stringify(Object.keys(report))}`);
    for (const name of HOLDING) assert.ok((report[name] ?? []).length > 0, name);
    const text = JSON.stringify(report);
    assert.ok(report['conversations']?.some(({ kind }) => kind === 'turn') && report['conversations'].some(({ kind }) => kind === 'session'));
    assert.deepEqual(report['conversations']?.filter(({ kind }) => kind === 'workflow').map(({ workflow, waitsFor }) => [workflow, waitsFor]), [['return-item', 'customer']]);
    assert.ok(report['conversations'].some((one) => one['kind'] === 'case' && JSON.stringify(one).includes(PERSON)), 'what a person was asked for');
    assert.ok(report['actions']?.some(({ kind, args }) => kind === 'waiting' && JSON.stringify(args).includes('DS-20388')), 'what waits for a yes, with its arguments');
    assert.equal(text.includes('Otherstreet') || text.includes('cust-2'), false, 'nothing of another customer');
    assert.equal(/"token"/.test(text), false, 'nothing with which somebody could say yes in their name');

    const [others, elsewhere] = [await everything(world, tenantScope(SHOP)), await traces(world, HOTEL, 'cust-1')];
    assert.ok(elsewhere.length > 0);
    const { request } = await carryOut(world, SHOP, 'cust-1', 'erasure');
    assert.equal(request.status, 'completed');
    assert.deepEqual(await traces(world, SHOP, 'cust-1'), []);
    assert.deepEqual(await traces(world, HOTEL, 'cust-1'), elsewhere, 'the same name with another tenant is somebody else');
    const now = await everything(world, tenantScope(SHOP));
    for (const place of await traces(world, SHOP, 'cust-2', 'Otherstreet')) if (others.has(place)) assert.equal(now.get(place), others.get(place), place);
    assert.ok((await traces(world, SHOP, 'cust-2', 'Otherstreet')).length >= 4);

    // Their session is over, the yes that was asked for cannot be given, and the other customer goes on.
    assert.equal((await world.say(SHOP, mine.session, 'yes', { token: mine.token })).status, 404);
    assert.notEqual((await world.say(SHOP, other.session, 'yes', { token: other.token })).json.status, 'refused');
    const again = (await carryOut(world, SHOP, 'cust-1', 'access')).data as Record<string, JsonObject[]>;
    for (const name of HOLDING) assert.deepEqual(again[name], [], name);
    assert.ok((again['ledger'] ?? []).length > 0, 'the ledger keeps its entries, and says so');
    assert.equal((await world.ok(SHOP, 'demo-auditor', '/audit/verify', { body: {} })).verification.ok, true);
    // The customer may come back, as somebody new.
    await converse(world, SHOP, 'cust-1', 'Newstreet');
  });
}

function itsTime(on: string, open: OpenPlace): void {
  test(`the records of turns, the usage of models and what is remembered of decisions go when their time is over, and not before (${on})`, { timeout: 5 * 60_000 }, async (t) => {
    const world = await platform(t, open);
    const { targets } = await world.ok(SHOP, 'demo-privacy', '/retention');
    for (const name of ['transcripts', 'usage', 'decision-facts', 'workflows', 'cases']) assert.ok(targets.includes(name), JSON.stringify(targets));
    await world.twoPeople(SHOP, 'demo-privacy', 'demo-risk', '/retention/changes', { rules: { transcripts: 30, usage: 30, 'decision-facts': 30 } });
    await converse(world, SHOP, 'cust-1');
    const run = (): Promise<unknown> => world.server.modules.trust.retention.run(tenantScope(SHOP));
    const turns = async (): Promise<number> => [...await everything(world, tenantScope(SHOP))].filter(([place]) => place.startsWith('runtime.turn.')).length;
    const remembered = async (): Promise<number> => [...await everything(world, tenantScope(SHOP))].filter(([place]) => place.startsWith('policy.facts/')).length;
    const kept = await turns();
    assert.equal(kept, 4);
    await world.server.modules.facts.settled();
    const decisions = await remembered();
    assert.ok(decisions >= 3, String(decisions));
    world.wait(29 * DAY);
    await run();
    assert.deepEqual([await turns(), await remembered()], [kept, decisions]);
    world.wait(2 * DAY);
    await run();
    assert.deepEqual([await turns(), await remembered()], [0, 0]);
    assert.deepEqual(await traces(world, SHOP, 'cust-1'), [], 'and no index names what is gone');
  });
}

const TURNS = [['a request for a person', [], PERSON], ['a question', [], 'where is my order DS-20417, to 5 Secretstreet'], ['a change that asks first', [], 'cancel order DS-20417'], ['a workflow that begins', [], RETURN], ['the yes to it', ['cancel order DS-20417'], 'yes']] as const;

/**
 * The ledger takes one entry after the other: an erasure, which writes to it, cannot be waited for from inside of it.
 * Inside of it are its stream and the two things it keeps in the state of `trust`: who waits for a turn, and the last checkpoint.
 * Which entry comes with one of the two depends on how many came before, so a test that holds them waits for itself only now and then.
 */
const OF_THE_LEDGER = /^[^/]*ledger|^trust[.]state[/]ledger[.](turn|checkpoint)$/;

function underWay(on: string, open: OpenPlace, calls: RegExp, turns: readonly (typeof TURNS)[number][]): void {
  for (const [name, before, text] of turns) {
    test(`an erasure at any moment of a turn is not undone by it: ${name} (${on})`, { timeout: 10 * 60_000 }, async (t) => {
      // What the rounds of the background write is no moment of a turn, and nobody waits for it.
      const world = await platform(t, open, { rounds: false });
      await people(world);
      let tried = 0;
      for (let at = 1; ; at += 1) {
        const customer = `cust-under-way-${at}`;
        const token = world.token(SHOP, customer);
        const session = await world.session(SHOP, token);
        for (const said of before) await world.say(SHOP, session, said, { token });
        let seen = 0;
        let busy = false;
        let erasing: Promise<void> | undefined;
        world.before(async (call, args) => {
          const [scope] = args;
          if (busy || scope?.tenantId !== SHOP || !calls.test(call) || OF_THE_LEDGER.test(`${String(args[1])}/${String(args[2])}`) || (seen += 1) !== at) return;
          busy = true;
          erasing = erase(world, customer);
          await erasing;
          busy = false;
        });
        const { status } = await world.say(SHOP, session, text, { token });
        await world.server.modules.refusals.settled();
        world.before(undefined);
        assert.ok(status < 500 || status === 503, `${at}: ${status}`);
        // A turn may pass over an error of the store. An erasure that failed must not go unseen by that.
        await erasing;
        if (seen < at) break;
        tried += 1;
        assert.deepEqual(await traces(world, SHOP, customer), [], `an erasure before call ${at}`);
      }
      // What was changed in the tenant's system has its receipt, whoever was erased meanwhile.
      const { ledger } = world.server.modules.trust;
      const records = [];
      for (let page = await ledger.read(tenantScope(SHOP), { limit: 1000 }); page.records.length > 0; page = await ledger.read(tenantScope(SHOP), { limit: 1000, afterSequence: page.records.at(-1)?.sequence ?? 0 })) records.push(...page.records);
      const started = records.filter(({ body }) => body['type'] === 'action.execution.started');
      const receipts = records.filter(({ kind, body }) => kind === 'receipt' && (body['action'] as JsonObject | undefined)?.['access'] === 'write' && body['execution'] !== undefined);
      assert.equal(receipts.length, started.length);
      assert.equal(started.length > 0, text === 'yes');
      t.diagnostic(`${tried} moments`);
      assert.ok(tried > 5, String(tried));
    });
  }
}

const ROUNDS = 90;

/**
 * Both run at once and neither waits for the other. In each round one of the two is slow, so that the
 * other gets through between two of its calls; how slow is by chance, from numbers that are the same each time.
 */
function besides(on: string, open: OpenPlace): void {
  test(`an erasure that runs beside a turn leaves nothing, in whatever order their calls come (${on})`, { timeout: 5 * 60_000 }, async (t) => {
    const world = await platform(t, open, { rounds: false });
    await people(world);
    const ofErasure = new AsyncLocalStorage<true>();
    let number = 1;
    const below = (limit: number): number => ((number = (number * 1103515245 + 12345) & 0x7fffffff) >> 8) % limit;
    for (let round = 0; round < ROUNDS; round += 1) {
      const [name, before, text] = TURNS[round % TURNS.length] as (typeof TURNS)[number];
      const customer = `cust-beside-${round}`;
      const token = world.token(SHOP, customer);
      const session = await world.session(SHOP, token);
      for (const said of before) await world.say(SHOP, session, said, { token });
      const at = 1 + below(56);
      const slowErasure = below(4) === 0;
      let seen = 0;
      let erasing: Promise<void> | undefined;
      world.before(async (_call, [scope]) => {
        if (scope?.tenantId !== SHOP) return;
        if (ofErasure.getStore() === undefined && (seen += 1) === at) erasing = ofErasure.run(true, () => erase(world, customer));
        const slow = (ofErasure.getStore() === true) === slowErasure;
        for (let wait = slow ? below(120) : 0; wait > 0; wait -= 1) await new Promise((resolve) => setImmediate(resolve));
      });
      await world.say(SHOP, session, text, { token });
      await (erasing ??= erase(world, customer));
      await world.server.modules.refusals.settled();
      world.before(undefined);
      assert.deepEqual(await traces(world, SHOP, customer), [], `round ${round}, ${name}, from call ${at}`);
    }
  });
}

/** The calls that change something: on a store where each takes its time, the only ones. */
export const WRITES = /\.(set|put|delete|append|trim|enqueue|increment)$/;

/** `calls`: the calls to the store before which a turn is interrupted. The yes to a change makes the most of them. */
export function personalDataTests(on: string, open: OpenPlace, calls: RegExp, turns: 'every turn' | 'the yes'): void {
  wholeRequest(on, open);
  itsTime(on, open);
  underWay(on, open, calls, turns === 'every turn' ? TURNS : TURNS.slice(-1));
  if (turns === 'every turn') besides(on, open);
}
