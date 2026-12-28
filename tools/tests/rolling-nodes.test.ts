/** What a client of the rolling restart meets at the port of a node that is gone. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDemoSignIn } from '../lib/demo.mjs';
import { Client, freePort } from './rolling-nodes.js';
import { worldOf } from './server-helpers.js';

test('a node has a port no other test is given: the demo shop of another test has the same name and refuses its customers', async (t) => {
  const ports = await Promise.all(Array.from({ length: 20 }, freePort));
  assert.deepEqual(ports.filter((port) => port < 20_000 || port >= 30_000), []);
  // Why it matters: this is the refusal a customer gets who comes to the wrong server.
  const other = await worldOf(t);
  const lost = new Client({ at: 1, ports: [other.server.address.port], tenant: 'demo-shop', token: createDemoSignIn().token('demo-shop', 'cust-1') });
  await assert.rejects(lost.open(), /cust-1 got no answer to \/v1\/disclosure: .*"unauthenticated","message":"Sign in is required for this request\."/);
  assert.ok(other.server.address.port >= 32_768, 'a system gives ports above those of the nodes');
});
