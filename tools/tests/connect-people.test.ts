/** Who may do what with the wizard, what a second person decides on, and what happens when something changed or broke in between. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import { contentOf, journeys, prepareSystem, talkAsCustomer, type Ask } from '../lib/connect-journey.mjs';
import { watched, type Before } from './admin-helpers.js';
import { NEW, connectWorld, type ConnectWorld } from './connect-world.js';

const status = async (work: Promise<unknown>): Promise<number> => work.then(() => 200, (error: Error) => Number(/: (\d{3}) /.exec(error.message)?.[1] ?? assert.fail(error.message)));
/** The one word that says why. */
const refusal = async (work: Promise<unknown>): Promise<string | undefined> => work.then(() => undefined, (error: Error) => /could not be looked at: ([a-z_]+)"/.exec(error.message)?.[1] ?? error.message);
type Ready = Awaited<ReturnType<typeof prepareSystem>>;
interface Prepared {
  readonly world: ConnectWorld;
  readonly admin: Ask;
  readonly second: Ask;
  readonly ready: Ready;
  /** Asks for the draft, with the second person's yes. Returns the id of the change. */
  approved(version?: number): Promise<string>;
}
async function prepared(t: TestContext, who = 'demo-admin', options: Parameters<typeof connectWorld>[1] = {}): Promise<Prepared> {
  const world = await connectWorld(t, options);
  const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
  const ready = await prepareSystem(world.person(who), journeys(world.systems).openapi, 'generic');
  return {
    world, admin, second, ready,
    async approved(version = ready.version) {
      const { change: { id } } = await admin(`${ready.at}/changes`, { version, reason: 'for the test' });
      await second(`/changes/${id}/decision`, { approve: true });
      return id as string;
    },
  };
}

test('one prepares, another takes over, and only who may do each part alone asks for all of it, approves it and carries it out', async (t) => {
  const { world, admin, second, ready: { at, draft, version }, approved } = await prepared(t, 'demo-business');
  const [business, engineer, risk] = [world.person('demo-business'), world.person('demo-engineer'), world.person('demo-risk')];
  // The state is on the server: somebody else sees it as it was left.
  assert.deepEqual((await engineer(at)).draft, draft);
  const taken = await engineer(at, { version, content: { ...contentOf(draft), title: 'Deliveries, looked at again' } }, 'PUT');
  assert.equal(await status(business(at, { version, content: contentOf(draft) }, 'PUT')), 409, 'who still has the old one open does not undo it');
  assert.equal(taken.draft.updatedBy, 'demo-engineer');

  for (const person of [business, engineer]) assert.equal(await status(person(`${at}/changes`, { version: taken.version, reason: 'mine alone' })), 403, 'nobody asks for more than they may do part by part');
  assert.equal(await status(admin(`${at}/changes`, { version, reason: 'an old look' })), 409, 'what is sent is what was seen');
  const { change: { id } } = await admin(`${at}/changes`, { version: taken.version, reason: 'connect' });
  assert.equal(await status(admin(`/changes/${id}/decision`, { approve: true })), 403, 'not by who asked');
  assert.equal(await status(admin(`/changes/${id}/apply`, {})), 409, 'not before a second person');
  for (const person of [business, engineer]) assert.equal(await status(person(`/changes/${id}/decision`, { approve: true })), 403);
  const shown = await risk(`/changes/${id}`);
  const [summary] = shown.content.parts;
  assert.equal(summary.part, 'summary');
  const [read, write] = summary.wanted.actions;
  assert.deepEqual([read.does, read.confirmation, write.does, write.confirmation, write.calls], ['read', 'never', 'write', 'always', 'POST /customers/{customerId}/deliveries/{deliveryId}/move']);
  assert.deepEqual([read.customerFrom, write.customerFrom, write.asksFor.map(({ name, couldName }: any) => [name, couldName])], ['sign-in', 'sign-in', [['deliveryId', 'something'], ['newDate', undefined]]]);
  assert.deepEqual(write.departures, [{ code: 'asked_for_a_reference', field: '/path/deliveryId' }], 'that the customer says which one it is');
  assert.deepEqual([summary.wanted.system.address, summary.wanted.system.credential, summary.wanted.system.isNew], [`${world.systems}/deliveries`, null, true]);
  assert.deepEqual([summary.wanted.assistant.brand.name, summary.wanted.assistant.alwaysSaid.length > 0, summary.wanted.moves.map(({ text, from, to }: any) => [text, from, to])], ['Mira', true, [['my deliveries', 'orders', 'custom.list_deliveries'], ['move delivery', 'orders', 'custom.move_delivery'], ['move my delivery', 'orders', 'custom.move_delivery']]]);
  assert.ok(read.shows.some(({ from, masked }: any) => from === '/deliveries/*/courierPhone' && masked) && !JSON.stringify(read.shows).includes('routeNotes'));
  await second(`/changes/${id}/decision`, { approve: true });
  assert.equal(await status(engineer(`/changes/${id}/apply`, {})), 403, 'an approval does not lend a permission');
  assert.deepEqual((await admin('/bindings')).items, []);
  const next = await approved(taken.version);
  assert.equal((await admin(`/changes/${next}/apply`, {})).change.status, 'applied');
  assert.equal(await status(admin(`${at}/changes`, { version: taken.version, reason: 'again' })), 409, 'it is in force already');
});

test('a draft is seen by nobody but the staff of its tenant, and nothing of it reaches a customer or the tenant\'s records', async (t) => {
  const { world, admin, ready: { at, draft } } = await prepared(t);
  const other = world.person('demo-admin', 'demo-shop');
  assert.deepEqual((await other('/connect/drafts')).items, []);
  const content = contentOf(draft);
  for (const work of [() => other(at), () => other(at, { version: 3, content }, 'PUT'), () => other(`${at}/remove`, { version: 3 }), () => other(`${at}/sandbox`, { talk: { turns: [{ text: 'hello' }] } }), () => other(`${at}/preview`, { operation: 'listDeliveries', arguments: {} }), () => other(`${at}/changes`, { version: 3, reason: 'mine now' })]) assert.equal(await status(work()), 404);

  // The sandbox had a confirmed change in it, and still nothing left the platform but the look at the document.
  assert.deepEqual([world.seen, world.changes()], [['GET /systems/deliveries/openapi.json'], []]);
  const types = new Set((await world.ledger(NEW)).map(({ type }) => type));
  for (const type of types) assert.doesNotMatch(type, /^(agent|conversation|turn|action\.(executed|requested|trial))/, 'no conversation and no action is on record');
  const receipts = (await world.server.modules.trust.ledger.read(tenantScope(NEW), { limit: 1000 })).records.filter(({ kind }) => kind === 'receipt');
  assert.deepEqual(receipts, []);
  assert.deepEqual((await admin('/conversations/search', {})).items, []);
  assert.deepEqual([(await admin('/actions')).items.some(({ id }: any) => String(id).startsWith('custom.')), (await admin('/policies')).active], [false, null]);

  const customer = world.customer('cust-1');
  const { sessionId, brand } = await customer('/v1/disclosure', { locale: 'en' });
  assert.equal(brand, undefined);
  const reply = await customer('/v1/chat', { sessionId, locale: 'en', idempotencyKey: 'early-question', input: { kind: 'text', text: 'show my deliveries' } });
  assert.doesNotMatch(JSON.stringify(reply), /DL-1001|custom\./);
  assert.equal(world.seen.length, 1);
});

test('what was approved is put in force only over what was seen, and nothing of it otherwise', async (t) => {
  const { world, admin, approved, ready: { at, version } } = await prepared(t);
  const id = await approved();
  const web = { settings: { origins: ['https://www.new-shop.example'], limits: {} } };
  await world.put(NEW, 'demo-admin', '/tenant/web', web);
  assert.equal(await status(admin(`/changes/${id}/apply`, {})), 409);
  assert.deepEqual([(await admin('/connectors')).items, (await admin('/bindings')).items, (await admin('/policies')).active], [[], [], null]);
  const again = await approved(version);
  assert.equal((await admin(`/changes/${again}/apply`, {})).change.status, 'applied');
  assert.deepEqual((await admin('/tenant')).web?.origins ?? web.settings.origins, web.settings.origins, 'and what was changed meanwhile stays');
  assert.equal((await admin(at)).connectionApproved, true);
});

test('a publication cut off at any write leaves no action a customer could use before all of it is there, and is completed by asking again', async (t) => {
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const claims = (): JsonObject => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 600 });
  const hook: { before: Before } = { before: () => undefined };
  const { world, admin, approved } = await prepared(t, 'demo-admin', { claims, server: { clock: { now }, wrapStore: watched((call, args) => hook.before(call, args)) } });
  const journey = journeys(world.systems).openapi;
  const own = async (): Promise<number> => (await admin('/actions')).items.filter(({ id }: any) => String(id).startsWith('custom.')).length;
  const done = new Set<number>();
  let last = 500;
  // Each attempt goes on where the one before ended, and is let through one write more: so every write is once the last.
  for (let through = 0; last >= 500; through += 1) {
    assert.ok(through < 80, 'it comes to an end');
    ahead += 5_000;
    const id = await approved();
    let [count, applying] = [0, false];
    hook.before = (call, args) => {
      applying ||= call === 'events.append' && JSON.stringify(args[2]).includes('approval.applying');
      // As if the process ended: that write and all after it fail, also those that would say that it failed.
      if (applying && /^(kv\.(set|delete|increment)|documents\.(put|delete)|events\.append|jobs\.enqueue)$/.test(call) && (count += 1) > through + 1) throw new Error('the process ended');
    };
    last = await status(admin(`/changes/${id}/apply`, {}));
    hook.before = () => undefined;
    done.add([(await admin('/connectors')).items.length, (await admin('/policies')).active ? 1 : 0, (await admin('/bindings')).items.length].reduce((sum, one) => sum + one, 0));
    await world.server.modules.mode.refresh();
    if ((await own()) > 0) break;
    const { sessionId } = await world.customer('cust-1')('/v1/disclosure', { locale: 'en' });
    const reply = await world.customer('cust-1')('/v1/chat', { sessionId, locale: 'en', idempotencyKey: `cut-off-after-${through}`, input: { kind: 'text', text: 'move my delivery' } });
    assert.doesNotMatch(JSON.stringify(reply), /custom\.|Which delivery|not available at the moment/, 'the assistant is as it was before');
    assert.deepEqual(world.arrivals(), []);
  }
  for (const parts of [0, 1, 2, 3, 4]) assert.ok(done.has(parts), `cut off with ${parts} things in force: ${[...done].join()}`);
  if (last >= 500) assert.ok([200, 409].includes(await status(approved().then((id) => admin(`/changes/${id}/apply`, {})))), 'or everything is in force already');
  await talkAsCustomer(world.customer('cust-1'), journey, 'at-the-end');
  assert.equal(world.arrivals().length, 1);
});

test('a real look needs the connection approved, is a read, is masked for who may not see people, and is on record', async (t) => {
  const { world, admin, second, ready: { at, version } } = await prepared(t);
  const engineer = world.person('demo-engineer');
  const look = (who: Ask, more: JsonObject = {}): Promise<any> => who(`${at}/preview`, { operation: 'listDeliveries', arguments: {}, subjectId: 'cust-7', real: true, ...more });
  assert.equal(await refusal(look(admin)), 'connection_not_approved', 'one person\'s draft reaches no system');
  assert.equal(world.seen.length, 1);
  const { change: { id } } = await engineer(`${at}/connection`, { version, reason: 'to try the reads' });
  assert.equal(await status(engineer(`/changes/${id}/decision`, { approve: true })), 403);
  const { content } = await second(`/changes/${id}`);
  assert.deepEqual([content.current, Object.keys(content.wanted.settings.operations)], [null, ['listDeliveries']], 'the reads that were looked at, and no change');
  await second(`/changes/${id}/decision`, { approve: true });
  await engineer(`/changes/${id}/apply`, {});
  assert.equal((await admin(at)).connectionApproved, true);

  const seen = await look(admin);
  assert.equal(seen.from, 'system');
  assert.match(JSON.stringify(seen.result), /DL-1001/);
  assert.doesNotMatch(JSON.stringify(seen), /971500000123|ring twice/, 'as a customer would get it');
  await look(engineer);
  assert.equal(await refusal(look(admin, { operation: 'moveDelivery', arguments: { deliveryId: 'DL-1001', newDate: '2030-01-20' } })), 'trial_only_reads');
  assert.equal(await refusal(engineer(`${at}/preview`, { operation: 'listDeliveries', arguments: {}, real: true })), 'customer_not_identified', 'nobody is looked up without being named');
  assert.deepEqual(world.changes(), []);
  const reads = await world.ledger(NEW, 'admin.personal_data.read');
  assert.ok(reads.length >= 2 && reads.every(({ data }) => typeof data['route'] === 'string') && !JSON.stringify(reads).includes('cust-7'));
  assert.equal((await world.ledger(NEW, 'action.trial.read')).length, 2);
});

test('a description is fetched only from where the operator allows this tenant, and the answer does not say what is there', async (t) => {
  const { world, admin, ready: { at, version } } = await prepared(t);
  const fetched = (who: Ask, path: string, url: string, over: number): Promise<string | undefined> => refusal(who(`${path}/source`, { version: over, url }));
  for (const url of ['http://169.254.169.254/latest/meta-data', 'http://127.0.0.1:1/openapi.json', 'http://localhost/openapi.json', `http://127.0.0.1:${world.server.address.port}/v1/health`, 'file:///etc/passwd', 'http://user:pass@127.0.0.1/', 'https://no-such-host.invalid/x']) assert.equal(await fetched(admin, at, url, version), 'address_not_reachable', url);
  const other = world.person('demo-admin', 'demo-shop');
  const { draft: { id }, version: first } = await other('/connect/drafts', { title: 'Not mine', pack: 'generic' });
  assert.equal(await fetched(other, `/connect/drafts/${id}`, `${world.systems}/deliveries/openapi.json`, first), 'address_not_reachable', 'the system of one tenant is out of reach for another');
  assert.equal(world.seen.length, 1);
  // A tool server neither.
  const { version: next } = await other(`/connect/drafts/${id}`, { version: first, content: { title: 'x', pack: 'generic', brand: null, notices: {}, connection: journeys(world.systems).tools.connection, choices: {} } }, 'PUT');
  assert.equal(await refusal(other(`/connect/drafts/${id}/source`, { version: next, tools: true })), 'address_not_reachable');
  assert.equal(world.seen.length, 1);
});

test('nothing is taken that has no meaning, holds a secret, or was not looked at by a person', async (t) => {
  const { admin, ready: { at, draft, version } } = await prepared(t);
  const content = contentOf(draft) as any;
  const put = (change: (one: any) => void): Promise<any> => {
    const next = structuredClone(content);
    change(next);
    return admin(at, { version, content: next }, 'PUT');
  };
  const bad: ((one: any) => void)[] = [(one) => (one.approved = true), (one) => (one.connection.secret = 'x'), (one) => (one.connection.credentialRef = 7), (one) => (one.choices.listDeliveries.access = 'admin'), (one) => (one.pack = 'bank'), (one) => delete one.notices, (one) => (one.choices.moveDelivery.confirmation = 'never'), (one) => (one.brand.name = 'x'.repeat(61))];
  for (const change of bad) assert.equal(await status(put(change)), 400, String(change));
  let kept = await put((one) => (one.choices.moveDelivery.reviewed = false));
  assert.deepEqual(kept.problems, [{ code: 'not_reviewed', operation: 'moveDelivery' }]);
  assert.equal(await status(admin(`${at}/changes`, { version: kept.version, reason: 'unseen' })), 400);
  // A password in the place of its name is refused with the rest, and by its shape.
  kept = await admin(at, { version: kept.version, content: { ...content, connection: { ...content.connection, credentialRef: 'hunter2-the-password' } } }, 'PUT');
  assert.ok(kept.problems.some(({ code }: any) => code === 'connection_refused'), JSON.stringify(kept.problems));
  assert.equal(await status(admin(`${at}/changes`, { version: kept.version, reason: 'a secret' })), 400);
  for (const talk of [{ turns: [] }, { turns: [{ text: '' }] }, { turns: [{ confirm: 'yes' }] }, { turns: [{ text: 'a', confirm: true }] }, { turns: Array.from({ length: 21 }, () => ({ text: 'a' })) }, { turns: [{ text: 'a' }], customer: 'cust-1' }]) assert.equal(await status(admin(`${at}/sandbox`, { talk })), 400);
  assert.equal(await status(admin(`${at}/remove`, { version: 1 })), 409);
  await admin(`${at}/remove`, { version: kept.version });
  assert.equal(await status(admin(at)), 404);
});

test('trials of a tenant have a limit of their own, and the rest of its console none of that', async (t) => {
  // The time stands still: all of it is in one minute, however long it takes.
  const now = Date.now();
  const { world, admin, ready: { at } } = await prepared(t, 'demo-admin', { server: { clock: { now: () => now } } });
  const talk = { talk: { turns: [{ text: 'my deliveries' }] } };
  const statuses: number[] = [];
  for (let count = 0; count < 31; count += 1) statuses.push(await status(world.person(count % 2 ? 'demo-admin' : 'demo-engineer')(`${at}/sandbox`, talk)));
  assert.equal(statuses[0], 200);
  assert.equal(statuses.at(-1), 429, 'counted for the tenant and not for each of its people');
  assert.equal(await status(admin(`${at}/preview`, { operation: 'listDeliveries', arguments: {} })), 429);
  assert.equal(await status(admin(at)), 200);
  const other = world.person('demo-admin', 'demo-shop');
  const { draft: { id } } = await other('/connect/drafts', { title: 'Mine', pack: 'generic' });
  assert.equal(await status(other(`/connect/drafts/${id}/sandbox`, talk)), 400, 'another tenant is refused for what its draft lacks, and not for the number');
});

test('a connection is given no secret but one the operator meant for this tenant, whoever approved it', async (t) => {
  const environment = { PLATFORM_KEY: 'secret-of-the-platform', 'demo-shop_KEY': 'secret-of-another', [`${NEW}_KEY`]: 'own-secret' };
  for (const [reference, usable] of [['env:PLATFORM_KEY', false], ['env:demo-shop_KEY', false], ['env:NO_SUCH_KEY', false], [`env:${NEW}_KEY`, true]] as const) {
    const world = await connectWorld(t, { settings: { tenantSecretPrefixes: { env: '{tenant}_' } }, server: { environment } });
    const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
    const { at, draft, version } = await prepareSystem(admin, journeys(world.systems).openapi, 'generic');
    const kept = await admin(at, { version, content: { ...contentOf(draft), connection: { ...draft.connection, credentialRef: reference } } }, 'PUT');
    // By hand in the same way, for a connection and for a binding.
    const byHand = await status(admin('/connectors/changes', { connector: { id: 'by-hand', kind: 'rest', displayName: 'x', region: 'local', location: `${world.systems}/deliveries`, credentialRef: reference, readOnly: true, enabled: true, settings: { operations: { a: { method: 'GET', path: '/a' } } } }, reason: 'by hand' }));
    const binding = { actionId: 'orders.get_invoice', version: '1.0.0', source: 'tenant', target: { kind: 'rest', operation: 'a', connectorId: 'by-hand' }, argumentMapping: [], resultMapping: [], approval: { state: 'pending' }, secrets: { key: reference }, settings: {} };
    const bound = await admin('/bindings/changes', { binding, reason: 'by hand' }).then(() => 'taken', (error: Error) => error.message);
    assert.equal(bound.includes('this is not where the credentials of this tenant lie'), !usable, bound);
    if (!usable) {
      // Refused as soon as it is written, in the same words whether there is a secret or not, and nobody is asked to approve it.
      assert.deepEqual([kept.problems, byHand], [[{ code: 'credential_not_for_tenant' }], 400], reference);
      for (const path of ['connection', 'changes']) assert.match(await admin(`${at}/${path}`, { version: kept.version, reason: 'with a secret' }).then(() => 'taken', (error: Error) => error.message), /: 400 .*credential_not_for_tenant/, path);
      assert.equal(await refusal(admin(`${at}/preview`, { operation: 'listDeliveries', arguments: {}, subjectId: 'cust-7', real: true })), 'connection_not_approved');
      assert.deepEqual([world.seen.length, (await admin('/changes')).items.length], [1, 1], 'only the description was read, and only the sign-in was ever asked for');
      continue;
    }
    assert.deepEqual([kept.problems, byHand], [[], 200]);
    const { change: { id } } = await admin(`${at}/connection`, { version: kept.version, reason: 'with a secret' });
    await second(`/changes/${id}/decision`, { approve: true });
    await admin(`/changes/${id}/apply`, {});
    const before = world.seen.length;
    assert.equal(await refusal(admin(`${at}/preview`, { operation: 'listDeliveries', arguments: {}, subjectId: 'cust-7', real: true })), undefined, reference);
    assert.equal(world.seen.length - before, 1);
  }
});
