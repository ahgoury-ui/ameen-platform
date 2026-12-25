/** The public API of a running server: whose request it is, who may ask, and what is executed how often. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platformScope, tenantScope } from '@ameen/kernel';
import { eventsOf, send } from '../lib/http-client.mjs';
import { SITE, key, worldOf } from './server-helpers.js';

test('a customer opens a session, is told that they talk to an AI system, and is answered', async (t) => {
  const world = await worldOf(t);
  const token = world.token('demo-shop', 'cust-1');
  const opened = await world.call('demo-shop', '/v1/disclosure', { body: { locale: 'ar-AE' }, token });
  assert.equal(opened.status, 200, opened.text);
  assert.deepEqual([opened.json.locale, opened.json.disclosure.locale, opened.json.disclosure.show, opened.json.signedIn], ['ar', 'ar', true, true]);
  assert.match(opened.json.sessionId, /^s_[A-Za-z0-9_-]{40,}$/);
  const answer = await world.say('demo-shop', opened.json.sessionId, 'where is my order DS-20417?', { token });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.status, 'answered', answer.text);
  assert.match(answer.json.text, /DS-20417/);
  assert.equal(answer.json.disclosure.show, true, 'the first answer of the conversation shows the notice');
  assert.equal('tenantId' in answer.json || 'strategyLevel' in answer.json, false);
  assert.deepEqual([answer.headers['cache-control'], answer.headers['x-content-type-options']], ['no-store', 'nosniff']);
});

test('the host name alone says whose request it is: an unknown host is refused with a record, and nothing in a request names another tenant', async (t) => {
  const world = await worldOf(t, { tenants: ['demo-shop', 'demo-hotel'] });
  const token = world.token('demo-shop', 'cust-1');
  for (const host of ['nobody.localhost', '127.0.0.1', 'demo-shop.localhost.evil.example', 'ameen-platform', '']) {
    const refused = await send(world.server.address, host, '/v1/disclosure', { body: {}, token });
    assert.equal(refused.status === 404 || (host === '' && refused.status === 400), true, `${host}: ${refused.status}`);
    if (refused.json) assert.deepEqual([refused.json.error.code, refused.json.error.message], ['tenant_missing', 'This request is not linked to an organisation, so it cannot be processed.']);
  }
  // Free headers and body fields change nothing or refuse the request.
  const other = await world.call('demo-shop', '/v1/disclosure', { body: {}, token, headers: { 'x-tenant-id': 'demo-hotel', 'x-forwarded-host': 'demo-hotel.localhost', forwarded: 'host=demo-hotel.localhost' } });
  assert.match(other.json.disclosure.text, /changes an order/, 'still the shop');
  assert.equal((await world.call('demo-shop', '/v1/disclosure', { body: { tenantId: 'demo-hotel' }, token })).status, 400);
  // A token of one tenant is no token at another.
  const foreign = await world.call('demo-hotel', '/v1/disclosure', { body: {}, token });
  assert.deepEqual([foreign.status, foreign.json.error.code], [401, 'unauthenticated']);
  await world.server.modules.identity.settled();
  const platform = await world.server.modules.trust.ledger.read(platformScope(), { limit: 100 });
  assert.ok(platform.records.some(({ body }) => body['type'] === 'identity.tenant.refused' && JSON.stringify(body).includes('nobody.localhost')), 'the refusal is on the platform\'s own ledger');
  assert.equal((await world.server.modules.trust.ledger.verify(platformScope())).ok, true);
  assert.equal((await world.ledger('demo-hotel', 'identity.authentication.refused')).length, 1);
});

test('the reserved id of the platform is no tenant, whatever the registry says', async (t) => {
  const world = await worldOf(t);
  const { store } = world.server.modules;
  const shop = (await store.platform.tenants.get(platformScope(), tenantScope('demo-shop').tenantId))?.tenant;
  assert.ok(shop);
  await store.platform.tenants.put(platformScope(), { ...shop, id: tenantScope('ameen-platform').tenantId });
  await store.platform.directory.bind(platformScope(), 'host', 'inside.localhost', tenantScope('ameen-platform').tenantId);
  assert.equal((await send(world.server.address, 'inside.localhost', '/v1/disclosure', { body: {} })).status, 404);
  // A tenant that is suspended is answered like a name nobody has.
  await store.platform.tenants.put(platformScope(), { ...shop, status: 'suspended' });
  const suspended = await world.call('demo-shop', '/v1/disclosure', { body: {} });
  assert.deepEqual([suspended.status, suspended.json.error.code], [404, 'tenant_missing']);
});

test('only the sites on the tenant\'s list may ask: others get no header that lets them read, and a record is written', async (t) => {
  const world = await worldOf(t);
  const preflight = (origin: string) => world.call('demo-shop', '/v1/chat', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
  const allowed = await preflight(SITE);
  assert.deepEqual([allowed.status, allowed.headers['access-control-allow-origin'], allowed.headers['access-control-allow-headers'], allowed.headers.vary], [204, SITE, 'authorization, content-type', 'Origin']);
  assert.equal(allowed.headers['access-control-allow-credentials'], undefined);
  for (const origin of ['https://evil.example', 'null', `${SITE}.evil.example`, 'http://www.demo-shop.example', 'https://demo-shop.example']) {
    assert.deepEqual([(await preflight(origin)).status, (await preflight(origin)).headers['access-control-allow-origin']], [403, undefined], origin);
    const posted = await world.call('demo-shop', '/v1/disclosure', { body: {}, headers: { origin } });
    assert.deepEqual([posted.status, posted.headers['access-control-allow-origin']], [403, undefined], origin);
  }
  assert.equal((await world.call('demo-shop', '/v1/disclosure', { body: {}, headers: { origin: SITE } })).headers['access-control-allow-origin'], SITE);
  const own = `http://demo-shop.localhost:${world.server.address.port}`;
  const hosted = await send(world.server.address, `demo-shop.localhost:${world.server.address.port}`, '/v1/disclosure', { body: {}, headers: { origin: own } });
  assert.equal(hosted.status, 200, 'the frame of the widget, which is served from this host');
  const refusals = await world.ledger('demo-shop', 'server.request.refused');
  assert.ok(refusals.some(({ data }) => data['reason'] === 'origin_not_allowed' && data['origin'] === 'https://evil.example'));
});

test('a session belongs to the customer it was made for: nobody else can read, continue or confirm it, and the answer does not say that it exists', async (t) => {
  const world = await worldOf(t);
  const [ana, ben] = [world.token('demo-shop', 'cust-ana'), world.token('demo-shop', 'cust-ben')];
  const session = await world.session('demo-shop', ana);
  const asked = await world.say('demo-shop', session, 'cancel order DS-20417', { token: ana });
  assert.equal(asked.json.status, 'needs_confirmation', asked.text);
  const { token: confirmation } = asked.json.confirmation;
  const confirm = (sessionId: string, more: object) => world.call('demo-shop', '/v1/chat/confirm', { body: { sessionId, idempotencyKey: key(), accepted: true, token: confirmation }, ...more });
  const answers = [
    await world.say('demo-shop', session, 'hello', { token: ben }),
    await world.say('demo-shop', session, 'hello'),
    await confirm(session, { token: ben }),
    await confirm(session, {}),
    await world.call('demo-shop', '/v1/disclosure', { body: { sessionId: session }, token: ben }),
    await world.say('demo-shop', 's_this-session-was-never-made-by-anybody', 'hello', { token: ben }),
  ];
  for (const answer of answers) assert.deepEqual([answer.status, answer.json.error], [404, { code: 'not_found', message: 'The requested item was not found.', retryable: false }]);
  // In a session of his own, the token of her confirmation is worth nothing.
  const his = await confirm(await world.session('demo-shop', ben), { token: ben });
  assert.equal(his.status, 200);
  assert.deepEqual(await world.outcomes('demo-shop', 'orders.cancel_order'), ['awaiting_confirmation'], his.text);
  assert.deepEqual((await world.ledger('demo-shop', 'server.request.refused')).map(({ data }) => data['reason']), ['session_of_another', 'session_of_another', 'session_of_another', 'session_of_another', 'session_of_another']);
  // She still can.
  const done = await confirm(session, { token: ana });
  assert.equal(done.json.status, 'answered', done.text);
  assert.deepEqual(await world.outcomes('demo-shop', 'orders.cancel_order'), ['awaiting_confirmation', 'executed']);
});

test('a message or a yes that is sent twice with the same key is carried out once, also when both arrive at once', async (t) => {
  const world = await worldOf(t);
  const token = world.token('demo-shop', 'cust-1');
  const session = await world.session('demo-shop', token);
  const own = key();
  const [first, second] = await Promise.all([world.say('demo-shop', session, 'cancel order DS-20417', { token, key: own }), world.say('demo-shop', session, 'cancel order DS-20417', { token, key: own })]);
  const again = await world.say('demo-shop', session, 'cancel order DS-20417', { token, key: own });
  assert.deepEqual([second.json.turnId, again.json.turnId], [first.json.turnId, first.json.turnId]);
  const body = { sessionId: session, idempotencyKey: key(), accepted: true, token: first.json.confirmation.token };
  const yes = await Promise.all([1, 2, 3].map(() => world.call('demo-shop', '/v1/chat/confirm', { body, token })));
  assert.deepEqual(new Set(yes.map((answer) => answer.json.turnId)).size, 1);
  assert.equal(yes[0]?.json.status, 'answered', yes[0]?.text);
  // Another key does not make another cancellation of it.
  const more = await world.call('demo-shop', '/v1/chat/confirm', { body: { ...body, idempotencyKey: key() }, token });
  assert.notEqual(more.json.turnId, yes[0]?.json.turnId);
  assert.deepEqual((await world.outcomes('demo-shop', 'orders.cancel_order')).filter((outcome) => outcome === 'executed'), ['executed']);
});

test('a button is answered with its own id and value: a yes by the question it shows', async (t) => {
  const world = await worldOf(t);
  const token = world.token('demo-shop', 'cust-1');
  const session = await world.session('demo-shop', token);
  const asked = await world.say('demo-shop', session, 'cancel order', { token });
  assert.equal(asked.json.status, 'needs_input', asked.text);
  const choice = asked.json.ui.flatMap((payload: { actions?: { id: string; kind: string; value: unknown }[] }) => payload.actions ?? []).find((action: { kind: string }) => action.kind === 'reply');
  const input = choice ? { kind: 'ui_action', actionId: choice.id, value: choice.value } : { kind: 'text', text: 'DS-20417' };
  const chosen = await world.call('demo-shop', '/v1/chat', { body: { sessionId: session, idempotencyKey: key(), input }, token });
  assert.equal(chosen.json.status, 'needs_confirmation', chosen.text);
  const cancel = chosen.json.ui.flatMap((payload: { actions?: object[] }) => payload.actions ?? []).find((action: { kind: string }) => action.kind === 'cancel');
  const no = await world.call('demo-shop', '/v1/chat/confirm', { body: { sessionId: session, idempotencyKey: key(), accepted: false, question: cancel.value.question }, token });
  assert.equal(no.json.status, 'answered', no.text);
  const late = await world.call('demo-shop', '/v1/chat/confirm', { body: { sessionId: session, idempotencyKey: key(), accepted: true, token: chosen.json.confirmation.token }, token });
  assert.equal(late.status, 200);
  assert.equal((await world.outcomes('demo-shop', 'orders.cancel_order')).includes('executed'), false, late.text);
});

test('a streamed answer ends with the whole reply; what can be refused is refused before the stream begins', async (t) => {
  const world = await worldOf(t);
  const token = world.token('demo-shop', 'cust-1');
  const session = await world.session('demo-shop', token);
  const own = key();
  const body = { sessionId: session, idempotencyKey: own, input: { kind: 'text', text: 'where is my order DS-20417?' } };
  const streamed = await world.call('demo-shop', '/v1/chat/stream', { body, token });
  assert.match(String(streamed.headers['content-type']), /^text\/event-stream/);
  const events = eventsOf(streamed.text);
  assert.deepEqual([events[0]?.event, events[1]?.event, events.at(-1)?.event], ['status', 'text', 'done']);
  assert.equal(events.at(-1)?.data.text, events[1]?.data.text);
  const whole = await world.call('demo-shop', '/v1/chat', { body, token });
  assert.deepEqual(whole.json, events.at(-1)?.data, 'the same message by the other way is the same turn');
  const refused = await world.call('demo-shop', '/v1/chat/stream', { body: { ...body, sessionId: 's_somebody-elses-session-id' }, token });
  assert.deepEqual([refused.status, refused.json.error.code], [404, 'not_found']);
});
