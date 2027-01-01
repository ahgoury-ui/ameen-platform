/** From an address to a trial in service, and who may: the limits, the words, two at once, and a server that stops at any write. Decision 0128. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { platformScope, tenantScope, withTenant, type Tenant } from '@ameen/kernel';
import { PLATFORM } from './admin-helpers.js';
import { ADDRESS, DAY, MINUTE, TRIAL_PLAN, stoppingStore, trialWorld, type TrialWorld } from './trial-kit.js';
import { addPlan, onPlatform, planWith } from './usage-kit.js';

const tenantOf = async (world: TrialWorld, id: string): Promise<Tenant> => {
  const found = await world.server.modules.store.platform.tenants.get(platformScope(), tenantScope(id).tenantId);
  assert.ok(found, `there is no ${id}`);
  return found.tenant;
};
const typesIn = async (world: TrialWorld, id: string, type: string): Promise<number> => (await world.ledger(id, type)).length;

/** In service, once, with all it needs. */
async function isWhole(world: TrialWorld, id: string): Promise<void> {
  const { policy, metering, models } = world.server.modules;
  const tenant = await tenantOf(world, id);
  assert.deepEqual([tenant.status, tenant.mode, tenant.packIds], ['active', 'demo', ['bank']]);
  assert.deepEqual([await typesIn(world, id, 'metering.plan.set'), await typesIn(world, id, 'policy.rule_set.stored') > 0], [1, true]);
  await withTenant(tenant, async () => {
    const scope = tenantScope(id);
    const { state } = await metering.meter.refresh(scope, 100);
    assert.deepEqual(state.plans.map(({ plan }) => plan?.['id']), ['looking-around']);
    assert.ok(await policy.ruleSets.loadActive(scope));
    assert.ok(await models.settings.get(scope));
  });
  assert.deepEqual(await world.left(), { records: 1, places: 1, addresses: 1, tenants: [id] });
  assert.equal((await onPlatform(world, 'platform.trial.opened')).length, 1);
}

test('an address is enough for a trial: the link of the letter makes it, and leads back to it', async (t) => {
  const world = await trialWorld(t);
  assert.equal(await world.signsUp(), 'sent');
  const [letter] = await world.letters();
  assert.equal(letter?.to, ADDRESS);
  assert.match(letter.text, /^http:\/\/try\.localhost\/sign-up\/open\?code=[\w-]{43}$/m);
  const code = await world.code();
  assert.deepEqual(await world.trials.look(code, 'browser-one'), { address: ADDRESS, asked: true, pack: 'bank', locale: 'en' });
  assert.deepEqual(await world.trials.look(code, 'another'), { address: 'v…@visitors.example', asked: false, pack: 'bank', locale: 'en' }, 'whoever did not ask is shown enough to know whether it is theirs');
  assert.deepEqual((await world.left()).tenants, [], 'looking makes nothing');

  const opened = await world.trials.open(code, 'browser-one');
  assert.ok(opened.is === 'open');
  assert.match(opened.id, /^trial-[a-z2-7]{16}$/);
  await isWhole(world, opened.id);
  const { displayName, trial, locales, defaultLocale, createdAt } = await tenantOf(world, opened.id);
  assert.deepEqual([displayName, defaultLocale, locales.includes('ar')], [`Trial ${opened.id.slice(6, 10)}`, 'en', true], 'no word of the visitor\'s is in its name');
  // Two readings of the clock, one after the other.
  assert.ok(Math.abs(Date.parse(trial?.endsAt ?? '') - Date.parse(createdAt) - 14 * DAY) < MINUTE);

  assert.deepEqual(await world.trials.open(code, 'browser-one'), opened, 'pressed again it is the same');
  assert.deepEqual([await world.trials.open(code, 'another'), await world.trials.look(code, 'another')], [{ is: 'gone' }, undefined], 'and nobody else\'s');
  // Asked again, from elsewhere and written otherwise, it leads back.
  await world.signsUp('Visitor.One+again@Visitors.example', { browser: 'another', pack: 'generic' });
  assert.deepEqual(await world.trials.open(await world.code(), 'another'), opened);
  await isWhole(world, opened.id);
});

test('a link holds for half an hour, and a code nobody was sent opens nothing', async (t) => {
  const world = await trialWorld(t);
  await world.signsUp();
  const code = await world.code();
  await world.later(31 * MINUTE);
  for (const one of [code, 'x'.repeat(43), '']) assert.deepEqual([await world.trials.look(one, 'browser-one'), await world.trials.open(one, 'browser-one')], [undefined, { is: 'gone' }]);
  assert.deepEqual(await world.left(), { records: 0, places: 0, addresses: 0, tenants: [] });
});

test('the address is in the link and in the record, and nowhere else: no ledger, no log, no name, nothing of the trial', async (t) => {
  const world = await trialWorld(t);
  const id = await world.trial();
  const holds = (text: string): boolean => /visitor\.one|visitors\.example/i.test(text);
  assert.equal(holds(await world.kept(id)), false, 'nothing of the trial holds it');
  assert.equal(holds(JSON.stringify(world.log)), false);
  const platform = JSON.parse(await world.kept()) as unknown[];
  const where = platform.flatMap((part, index) => (typeof part !== 'string' && holds(JSON.stringify(part)) ? [platform[index - 1]] : []));
  assert.deepEqual(where.sort(), ['control.trials', 'control.trials.links']);
  assert.equal(holds((await world.ask(PLATFORM, 'demo-owner', '/platform/trials')).text), false, 'nor what the operator sees');
  await world.later(DAY + MINUTE);
  assert.equal((await world.kept()).includes('control.trials.links'), false, 'the link is gone with its time');
});

test('only what is an address is written to, and nothing a visitor writes is in a letter', async (t) => {
  const world = await trialWorld(t);
  for (const wrong of ['', 'nobody', 'a@b', 'a b@visitors.example', 'a@visitors.example, b@visitors.example', 'a@visitors.example\nBcc: b@visitors.example', '"a"@visitors.example', '<a@visitors.example>', `${'a'.repeat(65)}@visitors.example`]) await assert.rejects(world.signsUp(wrong), { code: 'validation_failed' }, wrong);
  await assert.rejects(world.signsUp(ADDRESS, { pack: 'another' }), { code: 'validation_failed' });
  await assert.rejects(world.signsUp(ADDRESS, { locale: 'xx' }), { code: 'validation_failed' });
  assert.deepEqual(await world.letters(), []);
  await world.signsUp('buy-now.at.evil.example@visitors.example');
  await world.signsUp('second@visitors.example', { locale: 'ar' });
  const [first, second] = await world.letters();
  assert.equal(`${first?.subject}${first?.text}`.includes('evil'), false);
  assert.match(second?.text ?? '', /مرحبًا/);
});

test('the limits are asked before a letter is made, and the page says the same whether an address is known or not', async (t) => {
  const world = await trialWorld(t, { signUp: { atOnce: 1, perAddress: 2, perNetwork: 6, mailsPerDay: 8 } });
  const id = await world.trial();
  const before = (await world.letters()).length;
  assert.deepEqual([await world.signsUp(ADDRESS), await world.signsUp('new@visitors.example')], ['full', 'full'], 'one has a trial and one has not');
  assert.equal((await world.letters()).length, before + 1, 'who has one gets the link back to it');
  assert.equal((await world.letters()).at(-1)?.to, ADDRESS);
  assert.equal(await world.signsUp(ADDRESS), 'full');
  assert.equal((await world.letters()).length, before + 1, 'the third for one address on a day is not written, and nobody is told');
  assert.deepEqual([await world.signsUp(), await world.signsUp()], ['full', 'full']);
  assert.equal(await world.signsUp(), 'network', 'the seventh from one network');
  assert.equal(await world.signsUp(ADDRESS, { network: '198.51.100.1' }), 'full');
  assert.equal(await world.signsUp('newer@visitors.example', { network: '198.51.100.1' }), 'full');
  assert.deepEqual([await world.signsUp(ADDRESS, { network: '198.51.100.1' }), await world.signsUp('newest@visitors.example', { network: '198.51.100.1' })], ['day', 'day'], 'and the ninth of the day');
  // The next day is a new one.
  await world.later(DAY + MINUTE);
  assert.equal(await world.signsUp(), 'full');
  assert.equal((await world.letters()).length, before + 2);
  assert.deepEqual((await world.left()).tenants, [id]);
});

test('an address that had its letters for today hears what everybody hears while there are places', async (t) => {
  const world = await trialWorld(t, { signUp: { perAddress: 1 } });
  assert.deepEqual([await world.signsUp(), await world.signsUp(), await world.signsUp('new@visitors.example')], ['sent', 'sent', 'sent']);
  assert.deepEqual((await world.letters()).map(({ to }) => to), [ADDRESS, 'new@visitors.example']);
});

test('the last place is taken once, however many come for it, and a place that is free again is given again', async (t) => {
  const world = await trialWorld(t, { signUp: { atOnce: 2 } });
  const people = ['one', 'two', 'three', 'four', 'five'];
  const codes: string[] = [];
  for (const who of people) {
    await world.signsUp(`${who}@visitors.example`, { browser: who });
    codes.push(await world.code());
  }
  const came = await Promise.all(codes.map((code, index) => world.trials.open(code, people[index] as string)));
  assert.deepEqual(came.map(({ is }) => is).sort(), ['full', 'full', 'full', 'open', 'open']);
  const open = came.flatMap((one) => (one.is === 'open' ? [one.id] : []));
  assert.deepEqual(await world.left(), { records: 2, places: 2, addresses: 2, tenants: open.sort() }, 'who got none has left nothing');
  await world.trials.end(open[0] as string, { why: 'operator', by: { kind: 'staff', id: 'one' } });
  await world.later(16 * MINUTE);
  await world.trials.tend(() => false);
  const full = came.findIndex(({ is }) => is === 'full');
  assert.equal((await world.trials.open(codes[full] as string, people[full] as string)).is, 'open', 'the same link, pressed again');
});

test('so many a day and no more, also when places are free', async (t) => {
  const world = await trialWorld(t, { signUp: { perDay: 1 } });
  await world.signsUp('one@visitors.example');
  const first = await world.code();
  await world.signsUp('two@visitors.example');
  const second = await world.code();
  assert.equal((await world.trials.open(first, 'browser-one')).is, 'open');
  assert.equal((await world.trials.open(second, 'browser-one')).is, 'full');
  assert.equal(await world.signsUp('three@visitors.example'), 'full');
  await world.later(DAY + MINUTE);
  await world.signsUp('three@visitors.example');
  assert.equal((await world.trials.open(await world.code(), 'browser-one')).is, 'open');
});

test('two clicks, two links and two servers make one trial, whichever write the other comes between', async (t) => {
  const store = stoppingStore();
  const world = await trialWorld(t, { server: { wrapStore: store.wrapStore }, signUp: { perAddress: 20, atOnce: 500, perDay: 500, mailsPerDay: 10_000 } });
  let reached = 0;
  for (let at = 0; ; at += 1) {
    const address = `one${at}@visitors.example`;
    await world.signsUp(address);
    const first = await world.code();
    await world.signsUp(address, { browser: 'browser-two' });
    const second = await world.code();
    const ids = new Set<string>();
    const press = (code: string, browser: string) => async (): Promise<void> => void ids.add(((one) => (one.is === 'open' ? one.id : one.is))(await world.trials.open(code, browser)));
    // Whoever comes between presses the same button, and also has a link of their own.
    const more = await store.meanwhile(at, async () => void (await Promise.all([press(first, 'browser-one')(), press(second, 'browser-two')()])), press(first, 'browser-one'));
    assert.equal(ids.size, 1, `at write ${at}: ${[...ids].join()}`);
    const [id = ''] = ids;
    assert.match(id, /^trial-/);
    assert.deepEqual([await typesIn(world, id, 'metering.plan.set'), (await tenantOf(world, id)).status], [1, 'active'], `at write ${at}`);
    if (!more) break;
    reached += 1;
  }
  assert.ok(reached > 9, `the other came between at ${reached} writes`);
  const { records, places, addresses, tenants } = await world.left();
  assert.deepEqual([records, places, addresses, tenants.length], [reached + 1, reached + 1, reached + 1, reached + 1]);
  assert.equal((await onPlatform(world, 'platform.trial.opened')).length, reached + 1);
});

for (const how of ['before', 'after'] as const) {
  test(`a server that stops ${how} any write of the making: pressed again it goes on, and there is one whole trial`, async (t) => {
    for (let at = 0; ; at += 1) {
      const store = stoppingStore();
      const world = await trialWorld(t, { server: { wrapStore: store.wrapStore } });
      await world.signsUp();
      const code = await world.code();
      const stopped = await store.during(at, how, () => world.trials.open(code, 'browser-one'));
      const opened = await world.trials.open(code, 'browser-one');
      assert.ok(opened.is === 'open', `at write ${at}: ${opened.is}`);
      await isWhole(world, opened.id);
      await world.server.stop();
      if (!stopped) {
        assert.ok(at > 12, `only ${at} writes`);
        break;
      }
    }
  });

  test(`a server that stops ${how} any write of the making, and nobody comes back: nothing of it stays, and nothing of it was served`, async (t) => {
    for (let at = 0; ; at += 1) {
      const store = stoppingStore();
      const world = await trialWorld(t, { server: { wrapStore: store.wrapStore } });
      await world.signsUp();
      const code = await world.code();
      const stopped = await store.during(at, how, () => world.trials.open(code, 'browser-one'));
      if (!stopped) {
        await world.server.stop();
        break;
      }
      // Whatever was written by then: it is in service with all of it or not at all.
      for (const id of (await world.left()).tenants) if ((await tenantOf(world, id)).status === 'active') await isWhole(world, id);
      const isDone = (await onPlatform(world, 'platform.trial.opened')).length > 0 && (await world.left()).tenants.length === 1 && (await tenantOf(world, (await world.left()).tenants[0] as string)).status === 'active';
      for (let round = 0; round < 3; round += 1) {
        await world.later(16 * MINUTE);
        await world.trials.tend(() => false);
      }
      const { records, places, addresses, tenants } = await world.left();
      // The last writes come after the trial is in service: then it is one, and not half of one.
      const isOpen = (await world.trials.open(code, 'browser-one').then(({ is }) => is, () => 'gone')) === 'open' || records === 1;
      if (!(isDone && isOpen)) assert.deepEqual([records, places, addresses, tenants], [0, 0, 0, []], `at write ${at}`);
      assert.ok((await onPlatform(world, 'platform.trial.ended')).length <= 1);
      assert.deepEqual(world.log.filter(({ event }) => event === 'trials.trouble'), []);
      await world.server.stop();
    }
  });
}

test('what one server makes and another gives up as left over is open and whole, or gone: never served in part, whichever write that comes between', async (t) => {
  const store = stoppingStore();
  const world = await trialWorld(t, { server: { wrapStore: store.wrapStore }, signUp: { atOnce: 500, perDay: 500, mailsPerDay: 10_000 } });
  const seen = new Set<string>();
  for (let at = 0; ; at += 1) {
    await world.signsUp(`one${at}@visitors.example`);
    const code = await world.code();
    const before = new Set((await world.left()).tenants);
    let is = '';
    const reached = await store.meanwhile(at, async () => {
      await world.later(11 * MINUTE);
      await world.trials.tend(() => false);
    }, async () => void ({ is } = await world.trials.open(code, 'browser-one')));
    const made = (await world.left()).tenants.filter((id) => !before.has(id));
    for (const id of made) assert.equal((await tenantOf(world, id)).status === 'active', is === 'open', `at write ${at}: ${is}`);
    if (is === 'open') assert.deepEqual(await Promise.all(made.map((id) => typesIn(world, id, 'metering.plan.set'))), [1]);
    seen.add(is);
    if (!reached) break;
  }
  assert.deepEqual([...seen].sort(), ['gone', 'open']);
  await world.later(16 * MINUTE);
  for (let round = 0; round < 2; round += 1) await world.trials.tend(() => false);
  const { records, places, addresses, tenants } = await world.left();
  assert.deepEqual([places, addresses, tenants.length], [records, records, records], 'nothing of what was given up is left');
});

test('off until two people open it with a plan that stops something; one closes it, and what was asked before does not open it again', async (t) => {
  const world = await trialWorld(t, { open: false });
  assert.equal(await world.signsUp(), 'closed');
  assert.equal((await world.trials.offer()).open, false);
  const charged = await addPlan(world, planWith('only-charged', { features: [], measures: { turns: { included: 1, above: { price: '1' } } } }));
  const sent = await world.ask(PLATFORM, 'demo-owner', '/platform/trials/sign-up', { body: { plan: 'only-charged', version: charged, reason: 'open' } });
  assert.deepEqual([sent.status, /stops conversations or turns/.test(sent.text)], [409, true], sent.text);
  const version = await addPlan(world, TRIAL_PLAN);
  const open = { body: { plan: 'looking-around', version, reason: 'open' } };
  const { change } = await world.ok(PLATFORM, 'demo-owner', '/platform/trials/sign-up', open);
  const late = (await world.ok(PLATFORM, 'demo-owner', '/platform/trials/sign-up', open)).change;
  assert.equal(await world.signsUp(), 'closed', 'asked for is not open');
  assert.equal((await world.ask(PLATFORM, 'demo-owner', `/platform/changes/${change.id}/decision`, { body: { approve: true } })).status, 403, 'not by the same person');
  await world.decide(PLATFORM, 'demo-owner', 'demo-owner-2', change.id);
  assert.equal(await world.signsUp(), 'sent');
  const code = await world.code();

  await world.ok(PLATFORM, 'demo-owner', '/platform/trials/sign-up/close', { body: { reason: 'too many' } });
  assert.deepEqual([await world.signsUp(), await world.trials.open(code, 'browser-one')], ['closed', { is: 'closed' }], 'the link that is out opens nothing either');
  assert.deepEqual(await onPlatform(world, 'platform.sign_up.closed'), [{ reason: 'too many' }]);
  const again = await world.ask(PLATFORM, 'demo-owner-2', `/platform/changes/${late.id}/decision`, { body: { approve: true } });
  assert.deepEqual([again.status, await world.signsUp()], [409, 'closed']);
  await world.openSignUp(TRIAL_PLAN).catch(() => undefined);
});
