/** The wizard from an empty tenant to a change a customer confirmed, by the calls of the console alone: once for an API described by an OpenAPI document, once for a tool server. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectSystem, journeys, talkAsCustomer } from '../lib/connect-journey.mjs';
import { connectWorld } from './connect-world.js';

for (const kind of ['openapi', 'tools'] as const) {
  test(`${kind}: from an empty tenant to a confirmed change in the chat, without code, and the change arrives once`, async (t) => {
    const world = await connectWorld(t);
    const journey = journeys(world.systems)[kind];
    const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
    assert.deepEqual([(await admin('/connectors')).items, (await admin('/bindings')).items, (await admin('/policies')).active], [[], [], null], 'the tenant is empty');
    const { shown } = await connectSystem({ admin, second }, journey, 'generic');
    assert.deepEqual(world.changes(), [], 'nothing before a customer said yes');
    // The second person saw the whole content, not a digest of it.
    assert.deepEqual(shown.content.parts.map(({ part }: { part: string }) => part), ['summary', 'connectors', 'policies', 'bindings', 'channel', 'overlays']);
    assert.ok(JSON.stringify(shown.content).includes(journey.write) && JSON.stringify(shown.content).includes(String(journey.connection['location'])));

    const { opened, replies } = await talkAsCustomer(world.customer('cust-1'), journey, kind);
    assert.match(opened.disclosure.text, /automated assistant.*\nWe keep this conversation for 30 days\./s);
    assert.deepEqual(opened.brand, { name: 'Mira', color: '#0b5c8a' });
    // Counted as they arrive: a system that knows the key does nothing twice, and would hide that it was sent twice.
    assert.deepEqual(world.arrivals(), world.changes());
    assert.equal(world.arrivals().length, 1, JSON.stringify(world.arrivals()));
    const [change] = world.changes();
    assert.ok(change && change.customer === 'cust-1' && change.key !== '', 'for the customer who signed in, with a key of its own');
    assert.doesNotMatch(JSON.stringify(replies), /971500000123|routeNotes|ring twice/, 'what was masked and what was left out is nowhere in the answers');
  });
}
