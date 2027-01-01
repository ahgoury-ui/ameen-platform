/** How a trial ends: by its time, by a person, by the operator, and with a server that stops at any write. Decision 0128. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { platformScope, tenantScope } from '@ameen/kernel';
import { PLATFORM } from './admin-helpers.js';
import { ADDRESS, DAY, HOUR, MINUTE, stoppingStore, trialWorld, type TrialWorld } from './trial-kit.js';
import { addPlan, onPlatform, planWith } from './usage-kit.js';

const statusOf = async (world: TrialWorld, id: string): Promise<string | undefined> => (await world.server.modules.store.platform.tenants.get(platformScope(), tenantScope(id).tenantId))?.tenant.status;
const tend = (world: TrialWorld): Promise<void> => world.trials.tend(() => false);
const NOTHING = { records: 0, places: 0, addresses: 0, tenants: [] };
const SYSTEM = { kind: 'system', id: 'one' } as const;
const quiet = (world: TrialWorld): void => assert.deepEqual(world.log.filter(({ event }) => event === 'trials.trouble'), []);

test('a trial ends with its days: a letter before, then out of service, then everything of it erased, and a receipt without the address', async (t) => {
  const world = await trialWorld(t, { signUp: { days: 5, warnDays: 2 } });
  const id = await world.trial();
  const letters = (await world.letters()).length;
  await world.later(2 * DAY);
  await tend(world);
  assert.equal((await world.letters()).length, letters, 'not yet');
  await world.later(DAY + MINUTE);
  await tend(world);
  await tend(world);
  const [last] = (await world.letters()).slice(letters);
  assert.equal((await world.letters()).length, letters + 1, 'once');
  assert.deepEqual([last?.to, last?.subject], [ADDRESS, 'Your trial ends soon']);
  assert.ok(last?.text.includes(new Date(world.now() + 2 * DAY - MINUTE).toISOString().slice(0, 10)));
  assert.equal(last?.text.includes('code='), false, 'it opens nothing');

  await world.later(2 * DAY);
  await tend(world);
  assert.equal(await statusOf(world, id), 'suspended');
  assert.equal(/visitors\.example/.test(await world.kept()), false, 'the address went first');
  await world.later(10 * MINUTE);
  await tend(world);
  assert.equal(await statusOf(world, id), 'suspended', 'it rests, as every tenant does before it is erased');
  await world.later(6 * MINUTE);
  await tend(world);
  assert.deepEqual(await world.left(), NOTHING);
  assert.equal(await world.kept(id), '[]');
  const [ended, ...more] = await onPlatform(world, 'platform.trial.ended');
  assert.deepEqual([ended?.['why'], ended?.['pack'], more.length], ['time', 'bank', 0]);
  assert.equal(/visitor/i.test(await world.kept()), false);
  quiet(world);
  // Whoever comes back gets another one.
  assert.notEqual(await world.trial(), id);
});

test('one wrong clock erases nothing, and no trial is warned about or ended because a server knows no time yet', async (t) => {
  const world = await trialWorld(t, { signUp: { days: 5 } });
  const id = await world.trial();
  const { documents } = world.server.modules.store.storage;
  const home = tenantScope(PLATFORM);
  await documents.put(home, 'control.metering', 'time', { kind: 'time', time: new Date(world.now() - MINUTE).toISOString() });
  await world.later(30 * DAY, true);
  await tend(world);
  assert.equal(await statusOf(world, id), 'active', 'a month in one step is a clock, and not a month');
  await documents.delete(home, 'control.metering', 'time');
  await tend(world);
  assert.equal(await statusOf(world, id), 'active');
  await world.later(MINUTE);
  await tend(world);
  assert.equal(await statusOf(world, id), 'suspended');
});

test('with no days of warning there is no letter about the end, also not in the moment in which it ends', async (t) => {
  const world = await trialWorld(t, { signUp: { days: 1, warnDays: 0 } });
  const id = await world.trial();
  await world.later(DAY + MINUTE, true);
  // The time that is believed is behind this server's clock, so the trial is not ended yet.
  await tend(world);
  assert.equal(await statusOf(world, id), 'active');
  assert.equal((await world.letters()).length, 1, 'the link and nothing else');
});

test('a trial of which the platform has no record, as a stopped server may leave it, is ended and erased like any other', async (t) => {
  const world = await trialWorld(t);
  const id = await world.trial();
  const { documents } = world.server.modules.store.storage;
  await documents.delete(tenantScope(PLATFORM), 'control.trials', id);
  await world.later(5 * MINUTE);
  await tend(world);
  assert.equal(await statusOf(world, id), 'active', 'not before somebody had the time to go on with it');
  for (let round = 0; round < 3; round += 1) {
    await world.later(16 * MINUTE);
    await tend(world);
  }
  assert.deepEqual(await world.left(), NOTHING);
  assert.equal(await world.kept(id), '[]');
});

test('the operator ends one at once, finds one by its address, and both are on record without it', async (t) => {
  const world = await trialWorld(t);
  const id = await world.trial();
  const find = async (address: string): Promise<unknown> => (await world.ok(PLATFORM, 'demo-owner', '/platform/trials/find', { body: { address } })).trial;
  assert.deepEqual([await find('VISITOR.one@visitors.example'), await find('nobody@visitors.example')], [id, null]);
  assert.deepEqual(await onPlatform(world, 'platform.trial.looked_for'), [{ trial: id }, { trial: null }]);
  const list = await world.ok(PLATFORM, 'demo-owner', '/platform/trials');
  assert.deepEqual([list.signUp.open, list.signUp.places, list.signUp.today, list.items.map((one: { id: string; state: string }) => [one.id, one.state])], [true, 1, 1, [[id, 'open']]]);

  await world.ok(PLATFORM, 'demo-owner', `/platform/trials/${id}/end`, { body: { reason: 'not what it is for' } });
  assert.equal(await statusOf(world, id), 'suspended', 'without waiting for a round');
  assert.equal(await find(ADDRESS), null);
  assert.equal((await world.ok(PLATFORM, 'demo-owner', '/platform/trials')).items[0].state, 'ending');
  await world.later(16 * MINUTE);
  await tend(world);
  assert.deepEqual(await world.left(), NOTHING);
  const { records } = await world.server.modules.trust.ledger.read(platformScope(), { limit: 1000 });
  const ended = records.find(({ body }) => body['type'] === 'platform.trial.ended')?.body;
  assert.deepEqual([(ended?.['data'] as { why: string }).why, (ended?.['data'] as { reason: string }).reason, (ended?.['actor'] as { id: string }).id], ['operator', 'not what it is for', 'platform:demo-owner']);
  assert.equal((await world.ask(PLATFORM, 'demo-owner', `/platform/trials/${id}/end`, { body: { reason: 'again' } })).status, 404);
});

test('a link that led to a trial leads to no other once that one has ended', async (t) => {
  const world = await trialWorld(t);
  const id = await world.trial();
  const code = await world.code();
  await world.trials.end(id, { why: 'person', by: SYSTEM });
  assert.deepEqual(await world.trials.open(code, 'browser-one'), { is: 'gone' });
  await world.later(16 * MINUTE);
  await tend(world);
  assert.deepEqual([await world.trials.open(code, 'browser-one'), await world.left()], [{ is: 'gone' }, NOTHING]);
});

test('a trial goes on to its end where the operator takes sign-up out of the settings or closes it', async (t) => {
  const world = await trialWorld(t);
  const id = await world.trial();
  await world.ok(PLATFORM, 'demo-owner', '/platform/trials/sign-up/close', { body: { reason: 'enough' } });
  await tend(world);
  assert.equal(await statusOf(world, id), 'active');
  await world.later(14 * DAY + HOUR);
  await tend(world);
  await world.later(16 * MINUTE);
  await tend(world);
  assert.deepEqual(await world.left(), NOTHING);
});

test('a trial gets no invoice, also not the last one', async (t) => {
  const world = await trialWorld(t, { signUp: { days: 60 } });
  const id = await world.trial();
  await world.later(40 * DAY);
  await world.server.caretaker.round();
  await world.trials.end(id, { why: 'person', by: SYSTEM });
  await world.later(16 * MINUTE);
  await tend(world);
  assert.deepEqual([(await world.ok(PLATFORM, 'demo-owner', '/platform/invoices')).items, await world.left()], [[], NOTHING]);
});

test('nobody makes, changes, erases or restores a trial in the way of a tenant, and nobody takes an id of its form', async (t) => {
  const world = await trialWorld(t);
  const id = await world.trial();
  const { tenant, version } = await world.ok(PLATFORM, 'demo-owner', `/platform/tenants/${id}`);
  const { id: _id, createdAt: _made, updatedAt: _changed, trial: _trial, ...record } = tenant;
  const plan = await addPlan(world, planWith('another', {}));
  const bundle = (await world.ok(PLATFORM, 'demo-owner', `/platform/tenants/${id}/export`, { body: {} })).bundle;
  const tries: [string, object, string?][] = [
    [`/platform/tenants/${id}`, { tenant: record, version }, 'PUT'], [`/platform/tenants/${id}`, { tenant: { ...record, status: 'suspended' }, version }, 'PUT'],
    ['/platform/tenants/trial-aaaaaaaaaaaaaaaa', { tenant: { ...record, status: 'provisioning' }, version: 0 }, 'PUT'],
    [`/platform/tenants/${id}/identity`, { change: 'assign-host', host: 'chat.demo-shop.example', reason: 'for the test' }], [`/platform/tenants/${id}/erase`, { version, reason: 'for the test' }],
    [`/platform/tenants/${id}/plan`, { plan: 'another', version: plan, from: new Date(world.now()).toISOString().slice(0, 7), reason: 'for the test' }],
    [`/platform/tenants/trial-aaaaaaaaaaaaaaaa/restore`, { bundle, reason: 'for the test' }],
  ];
  for (const [path, body, method = 'POST'] of tries) {
    const answer = await world.ask(PLATFORM, 'demo-owner', path, { body: body as never, method });
    assert.equal(answer.status, 409, `${path}: ${answer.status} ${answer.text}`);
    assert.match(answer.text, /trial/);
  }
  // Nor does a name below the domain of the trials, or the page itself, go to a tenant.
  await world.ok(PLATFORM, 'demo-owner', '/platform/tenants/demo-shop', { method: 'PUT', body: { tenant: { ...record, displayName: 'demo-shop', status: 'provisioning' }, version: 0 } });
  const assign = (host: string): Promise<unknown> => world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', '/platform/tenants/demo-shop/identity', { change: 'assign-host', host });
  for (const host of ['try.localhost', 'trials.localhost', `${id}.trials.localhost`, 'x.trials.localhost']) await assert.rejects(assign(host), /reserved/, host);
  await assign('chat.localhost');
});

for (const how of ['before', 'after'] as const) {
  test(`a server that stops ${how} any write of the ending: the next rounds bring it to its end, with one receipt`, async (t) => {
    const store = stoppingStore();
    const world = await trialWorld(t, { server: { wrapStore: store.wrapStore }, signUp: { atOnce: 500, perDay: 500 } });
    const seen = new Set<number>();
    const steps: [number, number, number] = [0, 0, 0];
    // In three parts, as it happens: it is told to end, and then two rounds, the second of which erases.
    for (const part of [0, 1, 2] as const) {
      for (let at = 0; ; at += 1) {
        const id = await world.trial(`one${part}-${at}@visitors.example`);
        const run = [() => world.trials.end(id, { why: 'person', by: SYSTEM }), () => tend(world), () => tend(world)] as const;
        let stopped = false;
        for (const index of [0, 1, 2] as const) {
          if (index === part) stopped = await store.during(at, how, run[index]);
          else await run[index]().catch(() => undefined);
          await world.later(16 * MINUTE);
        }
        // It may have been told to end and have stopped before that was written: then it was not told.
        if ((await world.left()).records > 0) await world.trials.end(id, { why: 'person', by: SYSTEM }).catch(() => undefined);
        for (let round = 0; round < 2; round += 1) {
          await world.later(16 * MINUTE);
          await tend(world);
        }
        assert.deepEqual(await world.left(), NOTHING, `part ${part}, write ${at}`);
        assert.equal(await world.kept(id), '[]');
        const { records } = await world.server.modules.trust.ledger.read(platformScope(), { afterSequence: Math.max(0, (await world.server.modules.trust.ledger.read(platformScope(), { limit: 1 })).bounds.last - 900), limit: 1000 });
        assert.equal(records.filter(({ body }) => body['type'] === 'platform.trial.ended' && body['subject'] === `tenant:${id}`).length, 1, `part ${part}, write ${at}`);
        seen.add(part);
        if (!stopped) break;
        steps[part] = at + 1;
      }
    }
    assert.ok(seen.size === 3 && steps[0] > 2 && steps[1] + steps[2] > 8, `writes: ${steps.join()}`);
  });
}

test('a letter about the end that a server took on and did not send is sent by the next, and a stop after it sends it twice at most', async (t) => {
  for (const how of ['before', 'after'] as const) {
    const store = stoppingStore();
    const world = await trialWorld(t, { server: { wrapStore: store.wrapStore }, signUp: { days: 2, warnDays: 1 } });
    await world.trial();
    await world.later(DAY + MINUTE);
    const before = (await world.letters()).length;
    for (const at of [0, 1]) await store.during(at, how, () => tend(world));
    await world.later(11 * MINUTE);
    await tend(world);
    await tend(world);
    const sent = (await world.letters()).length - before;
    assert.ok(sent >= 1 && sent <= 2, `${how}: ${sent}`);
    await world.server.stop();
  }
});
