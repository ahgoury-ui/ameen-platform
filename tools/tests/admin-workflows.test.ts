/** What staff see of the runs of workflows, and what they may do about one, over the admin API of a running server whose worker does the rest. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { adminWorld, type AdminWorld } from './admin-helpers.js';
import { PRAISE, adding } from './workflow-kit.js';

const SHOP = 'demo-shop';
const RUNS = '/workflow-runs';
const WORDS = 'You are the best shop in town';

interface Bench {
  readonly world: AdminWorld;
  /** One customer goes as far as they can: the run waits for staff. Answers with its session. */
  praise(customer: string): Promise<string>;
  say(customer: string, session: string, text: string): Promise<any>;
  ok(who: string, path: string, body?: object): Promise<any>;
  refused(status: number, who: string, path: string, body?: object): Promise<string>;
  /** The run as staff see it, once it waits for this. The worker brings it there in its own time. */
  until(id: string, waitsFor: string): Promise<any>;
}

async function bench(t: TestContext): Promise<Bench> {
  const world = await adminWorld(t);
  await world.twoPeople(SHOP, 'demo-business', 'demo-risk', '/overlays/changes', adding(PRAISE));
  const say: Bench['say'] = async (customer, session, text) => (await world.say(SHOP, session, text, { token: world.token(SHOP, customer) })).json;
  const ok: Bench['ok'] = async (who, path, body) => world.ok(SHOP, who, path, body === undefined ? {} : { body: body as never });
  return {
    world, say, ok,
    async praise(customer) {
      const session = await world.session(SHOP, world.token(SHOP, customer));
      assert.match((await say(customer, session, 'praise for the shop')).text, /What would you like to say/);
      assert.equal((await say(customer, session, WORDS)).status, 'needs_confirmation');
      await say(customer, session, 'yes');
      return session;
    },
    async refused(status, who, path, body) {
      const answer = await world.ask(SHOP, who, path, body === undefined ? {} : { body: body as never });
      assert.equal(answer.status, status, `${who} ${path}: ${answer.text}`);
      return answer.text;
    },
    async until(id, waitsFor) {
      for (;;) {
        const { run } = await ok('demo-operations', `${RUNS}/${id}`);
        if (run.waitsFor === waitsFor) return run;
        assert.notEqual(run.waitsFor, 'ended', JSON.stringify(run));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
  };
}

test('staff find what waits for them, decide on exactly what they see, and the run goes on to its end', { timeout: 5 * 60_000 }, async (t) => {
  const { world, praise, say, ok, refused, until } = await bench(t);
  const session = await praise('cust-1');
  const { items: [seen, ...more] } = await ok('demo-operations', `${RUNS}?waitsFor=approval`);
  assert.equal(more.length, 0);
  assert.deepEqual([seen.workflow.id, seen.customerId, seen.approval.action.id, seen.approval.args.comment, seen.approval.changed], ['x-praise', 'cust-1', 'support.submit_feedback', WORDS, undefined]);
  const at = `${RUNS}/${seen.id}`;

  await t.test('whoever may only read sees where it stands and not what the customer said, and each look is on record', async () => {
    for (const path of [RUNS, at]) {
      const text = JSON.stringify(await ok('demo-auditor', path));
      assert.ok(text.includes('x-praise') && text.includes('approval'));
      assert.equal(text.includes(WORDS) || text.includes('cust-1'), false, text);
    }
    const readings = (await world.ledger(SHOP, 'admin.personal_data.read')).filter(({ data }) => data['what'] === 'workflow-runs');
    assert.deepEqual(readings.map(({ data }) => [data['route'], data['masked']]), [[`GET ${RUNS}`, false], [`GET ${RUNS}`, true], [`GET ${RUNS}/:id`, true]]);
    await refused(400, 'demo-operations', `${RUNS}?waitsFor=nothing`);
    await refused(404, 'demo-operations', `${RUNS}/run_nobody_began`);
  });

  await t.test('a decision needs the permission, and is on what was shown', async () => {
    const yes = { accepted: true, digest: seen.approval.digest };
    await refused(403, 'demo-auditor', `${at}/decision`, yes);
    assert.match(await refused(409, 'demo-operations', `${at}/decision`, { ...yes, digest: 'sha-256:another' }), /shown_otherwise/);
    await ok('demo-operations', `${at}/decision`, yes);
    assert.match(await refused(409, 'demo-risk', `${at}/decision`, yes), /nothing_to_decide/);
    const run = await until(seen.id, 'event');
    assert.deepEqual(run.decisions.map(({ covers, accepted, by }: any) => [covers, accepted, by]), [['send', true, 'demo-operations']]);
    assert.deepEqual(run.events, ['looked-into']);
  });

  await t.test('what happened is reported by who looks after customers, and only what the workflow names', async () => {
    await refused(403, 'demo-risk', `${at}/event`, { event: 'looked-into' });
    assert.match(await refused(400, 'demo-operations', `${at}/event`, { event: 'something-else' }), /event_unknown/);
    await ok('demo-operations', `${at}/event`, { event: 'looked-into' });
    const run = await until(seen.id, 'ended');
    assert.deepEqual([run.outcome.end, run.given, run.receipts.length], ['completed', {}, 1]);
    assert.deepEqual(await world.outcomes(SHOP, 'support.submit_feedback'), ['executed']);
    assert.match((await say('cust-1', session, 'hello')).text, /The shop has your words/);
    assert.equal((await ok('demo-operations', `${RUNS}?waitsFor=approval`)).items.length, 0);
  });
});

test('staff end a run with a reason that is kept, nothing of it is sent, and its customer is told', { timeout: 5 * 60_000 }, async (t) => {
  const { world, praise, say, ok, refused } = await bench(t);
  const session = await praise('cust-2');
  const { items: [{ id }] } = await ok('demo-operations', RUNS);
  await refused(403, 'demo-auditor', `${RUNS}/${id}/end`, { reason: 'It is not needed any more.' });
  await refused(400, 'demo-operations', `${RUNS}/${id}/end`, { reason: 'x' });
  await ok('demo-operations', `${RUNS}/${id}/end`, { reason: 'It is not needed any more.' });
  assert.deepEqual((await ok('demo-operations', `${RUNS}?waitsFor=ended`)).items.map((run: any) => [run.id, run.outcome.end]), [[id, 'cancelled']]);
  assert.match(await refused(409, 'demo-operations', `${RUNS}/${id}/end`, { reason: 'It is not needed any more.' }), /run_ended/);
  assert.equal((await world.ledger(SHOP, 'runtime.run.ended')).at(-1)?.data['reason'], 'It is not needed any more.');
  assert.deepEqual(await world.outcomes(SHOP, 'support.submit_feedback'), []);
  assert.match((await say('cust-2', session, 'hello')).text, /Praise for the shop/);
});
