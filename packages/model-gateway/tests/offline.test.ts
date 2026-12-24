/** The default: the mock answers inside the process, without a network or a credential. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createModelGateway, offlineGatewayConfig } from '../src/index.js';
import { FakeLedger, FakeStorage, HELLO, ManualTime, SHOP, collect, tenantOf, textIn, world } from './fakes.js';
import { tenantScope, withTenant, type IdentityPort } from '@ameen/kernel';

test('the mock serves every kind of call, always the same way, and takes the same steps as a provider', async () => {
  const time = new ManualTime();
  const storage = new FakeStorage(time.clock);
  const { model, usage } = createModelGateway({ config: offlineGatewayConfig('home-1'), storage: storage.port, ledger: new FakeLedger().port, identity: {} as Pick<IdentityPort, 'authorize'> });
  const scope = tenantScope(SHOP);
  await withTenant(tenantOf(SHOP, { residency: { restrict: true, home: 'home-1', allowed: [] } }), async () => {
    const hello = { ...HELLO, messages: [{ role: 'user' as const, content: 'Mail a@b.example' }] };
    const first = await model.generate(scope, hello);
    assert.equal(first.content, 'Mock answer to: Mail a@b.example');
    assert.deepEqual(await model.generate(scope, hello), first);
    assert.equal(textIn(await collect(model.stream(scope, hello))), first.content);
    const schema = { type: 'object', properties: { ok: { type: 'boolean' }, list: { type: 'array', minItems: 1, items: { enum: ['x'] } } }, required: ['ok', 'list'] };
    assert.deepEqual((await model.generate(scope, { ...HELLO, output: { name: 'o', schema } })).structured, { ok: false, list: ['x'] });
    const tools = [{ name: 'orders.cancel', description: '', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }];
    assert.deepEqual((await model.generate(scope, { ...HELLO, tools, toolChoice: 'required' })).toolCalls.map(({ name, arguments: args }) => [name, args]), [['orders.cancel', { id: 'mock' }]]);
    assert.deepEqual((await model.embed(scope, { texts: ['a b', 'b a'] })).vectors.map((vector) => vector.length), [32, 32]);
    assert.equal((await usage.read(scope)).length, 6);
  });
  assert.doesNotMatch(storage.dump(), /a@b\.example/);
});

test('without a way to the network a real provider is not reached, and says so', async () => {
  const w = world({ fetcher: undefined as never });
  await assert.rejects(w.ask(), { details: { reason: 'no_fetcher' } });
});
