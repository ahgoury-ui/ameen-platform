/**
 * The findings of the second review of the runtime, on the real packs and the real gateway: a
 * question nobody saw cannot be answered, a press answers the question it names, only the
 * customer in person says yes, and a negation counts for its own clause.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionGatewayPort, ActionOutcome, ActionRequest, ConfirmationSubmission, StoragePort, TurnInput, TurnResponse } from '@ameen/kernel';
import { dying, requestOf, tell, worldOf, type World } from './runtime-helpers.js';

const LEASE_MS = 120_001;
const STAFF = { kind: 'staff', id: 'bob' } as const;
const FLOWS = [['bank', 'transfer 500 from my current account to Omar Sample', 'payments.domestic_transfer'], ['hospitality', 'send housekeeping to my room', 'guest-services.request_housekeeping']] as const;

interface Seen {
  readonly requests: (readonly [ActionRequest, ActionOutcome])[];
  readonly confirmations: (readonly [ConfirmationSubmission, ActionOutcome])[];
}

function seeing(seen: Seen) {
  return (gateway: ActionGatewayPort): ActionGatewayPort => ({
    request: async (scope, request) => {
      const outcome = await gateway.request(scope, request);
      seen.requests.push([request, outcome]);
      return outcome;
    },
    confirm: async (scope, submission) => {
      const outcome = await gateway.confirm(scope, submission);
      seen.confirmations.push([submission, outcome]);
      return outcome;
    },
    lookup: (scope, query) => gateway.lookup(scope, query),
    withdraw: (scope, request) => gateway.withdraw(scope, request),
  });
}

const pressOn = (response: TurnResponse | undefined, kind: 'confirm' | 'cancel' = 'confirm'): TurnInput => {
  const button = response?.ui.flatMap((payload) => payload.actions ?? []).find((action) => action.kind === kind);
  return { kind: 'ui_action', actionId: kind, ...(button?.value === undefined ? {} : { value: button.value }) };
};
const carriedOut = (seen: Seen, sessionId: string, action: string): number =>
  seen.requests.filter(([request, outcome]) => request.sessionId === sessionId && request.actionId === action && outcome.status === 'executed').length
  + seen.confirmations.filter(([submission, outcome]) => submission.sessionId === sessionId && submission.accepted && outcome.status === 'executed').length;

/** Everything that could be taken for a yes, from a node that works, after the lease of the node that broke ran out. */
async function everyYes(world: World, pack: string, sessionId: string, seenReply: TurnResponse | undefined): Promise<string[]> {
  world.clock.advance(LEASE_MS);
  const node = world.node({ nodeId: `after-${sessionId}` });
  const texts: string[] = [];
  const sends: TurnInput[] = [{ kind: 'text', text: 'ok' }, { kind: 'ui_action', actionId: 'confirm' }, pressOn(seenReply), ...(seenReply?.confirmation ? [{ kind: 'confirmation', token: seenReply.confirmation.token, accepted: true } as const] : []), { kind: 'text', text: 'yes' }];
  for (const input of sends) texts.push((await tell(world, input, { sessionId }, node, pack)).response.text);
  return texts;
}

for (const [pack, say, action] of FLOWS) {
  test(`${pack}: the node's store stops at every write of the turn that asks; whatever the customer then sends, the real gateway carries nothing out`, async (t) => {
    let [broke, shown] = [0, 0];
    for (let at = 1; at <= 60; at += 1) {
      // A world of its own each time: what policy counts of one try does not weigh on the next.
      const seen: Seen = { requests: [], confirmations: [] };
      const world = await worldOf(t, { packIds: [pack], wrapActions: seeing(seen) });
      const sessionId = `stops-${at}`;
      const node = dying(world.storage, at);
      // What the customer receives is what the node still returns, if anything.
      const reply = await world.node({ storage: node.storage, nodeId: `dying-${at}` }).run(world.scope(pack), requestOf(world, say, { sessionId }, pack)).catch(() => undefined);
      if (reply?.status === 'needs_confirmation') {
        // The turn ended and gave its session back before the store stopped (what is written after that is tidying up), or the store never stopped: the question was shown, and a yes is good.
        shown += 1;
        await everyYes(world, pack, sessionId, reply);
        assert.equal(carriedOut(seen, sessionId, action), 1, `write ${at}: a yes to a question that was shown carries it out, once`);
        if (!node.dead()) break;
        continue;
      }
      assert.ok(node.dead(), `write ${at}: ${reply?.text}`);
      broke += 1;
      const texts = await everyYes(world, pack, sessionId, reply);
      const where = `write ${at}: told ${JSON.stringify(reply?.text)}, then ${JSON.stringify(texts)}`;
      assert.equal(carriedOut(seen, sessionId, action), 0, where);
      assert.deepEqual(seen.confirmations.filter(([submission]) => submission.sessionId === sessionId && submission.accepted), [], where);
      // A token the node had got from the gateway before it stopped reached nobody: not the customer, and not the session.
      assert.equal(reply?.confirmation, undefined, where);
      for (const text of texts) assert.doesNotMatch(text, /Please confirm|Reply yes|Still waiting/, where);
    }
    assert.ok(broke >= 8, `only ${broke} writes were tried`);
    assert.ok(shown >= 1, 'and with a store that works the question is shown');
  });

  test(`${pack}: the reply is ready and the node never gives the session back; "ok" from the customer, who saw nothing, changes nothing`, async (t) => {
    const seen: Seen = { requests: [], confirmations: [] };
    const world = await worldOf(t, { packIds: [pack], wrapActions: seeing(seen) });
    const { kv } = world.storage;
    let armed = true;
    const reached = Promise.withResolvers<void>();
    const never = (): Promise<never> => (reached.resolve(), new Promise(() => undefined));
    // The write that gives the session back never returns: the node stopped with it in its hands.
    const set: StoragePort['kv']['set'] = (scope, namespace, key, value, options) => (armed && namespace === 'runtime.sessions' && (value as { active?: unknown }).active === undefined ? never() : kv.set(scope, namespace, key, value, options));
    const stuck = world.node({ nodeId: 'stuck', storage: { ...world.storage, kv: { get: kv.get.bind(kv), delete: kv.delete.bind(kv), list: kv.list.bind(kv), increment: kv.increment.bind(kv), set } as StoragePort['kv'] } });
    // Until it is there, the session is still held and the customer would only be told to wait.
    await Promise.race([reached.promise, tell(world, say, {}, stuck, pack).then(() => assert.fail('the turn ended without giving its session back'))]);
    armed = false;
    const texts = await everyYes(world, pack, 's-1', undefined);
    assert.match(texts[0] ?? '', /^About your earlier message: /);
    assert.doesNotMatch(texts.join('\n'), /Please confirm|Reply yes|Still waiting/);
    assert.equal(carriedOut(seen, 's-1', action), 0, JSON.stringify(texts));
    assert.deepEqual(seen.confirmations.filter(([submission]) => submission.accepted), []);
  });
}

test('the Confirm of an older card, a press without an id and two presses at once, at the real gateway', async (t) => {
  const seen: Seen = { requests: [], confirmations: [] };
  const world = await worldOf(t, { wrapActions: seeing(seen), runtime: { wait: () => new Promise<void>((resolve) => setTimeout(resolve, 10)), limits: { busyRetries: 2000 } } });
  const a = await tell(world, 'transfer 500 from my current account to Omar Sample');
  const b = await tell(world, 'transfer 700 from my current account to Omar Sample');
  assert.deepEqual([a.response.status, b.response.status], ['needs_confirmation', 'needs_confirmation']);
  for (const old of [pressOn(a.response), { kind: 'ui_action', actionId: 'confirm' } as const, { kind: 'confirmation', token: a.response.confirmation?.token ?? '', accepted: true } as const]) {
    const pressed = await tell(world, old);
    assert.match(pressed.response.text, /no longer open\. Nothing was changed\.[\s\S]*Still waiting for your answer: Transfer money/);
  }
  assert.equal(carriedOut(seen, 's-1', 'payments.domestic_transfer'), 0);
  const both = await Promise.all([tell(world, pressOn(b.response)), tell(world, pressOn(b.response))]);
  assert.equal(carriedOut(seen, 's-1', 'payments.domestic_transfer'), 1, both.map(({ response }) => response.text).join(' | '));
  const sent = seen.confirmations.filter(([submission, outcome]) => submission.accepted && outcome.status === 'executed');
  assert.equal(sent.length, 1);
  assert.equal(seen.requests.find(([, outcome]) => outcome.status === 'confirmation_required' && outcome.confirmation.token === sent[0]?.[0].token)?.[0].args['amount'], '700', 'the transfer that was confirmed is the one that was shown last');
});

test('somebody else than the customer: no yes on any path, the gateway is told who answers, and the customer can still answer', async (t) => {
  const seen: Seen = { requests: [], confirmations: [] };
  const world = await worldOf(t, { packIds: ['generic'], wrapActions: seeing(seen) });
  const as = (sessionId: string, actor?: typeof STAFF) => (say: string | TurnInput) => tell(world, say, { sessionId, ...(actor ? { actor } : {}) }, world.runtime, 'generic');
  for (const id of ['account.reset_login', 'support.request_human_agent']) {
    const [staff, customer] = [as(id, STAFF), as(id)];
    const shown = await staff({ kind: 'ui_action', actionId: 'x', value: { choose: id } });
    assert.equal(shown.response.status, 'needs_confirmation', `${id}: a press that names an action shows it, and is no yes`);
    for (const yes of ['yes', pressOn(shown.response)]) assert.equal((await staff(yes)).response.status, 'refused', id);
    assert.deepEqual(seen.requests.filter(([request]) => request.sessionId === id), [], `${id}: nothing was asked of the gateway`);
    const done = await customer(pressOn(shown.response));
    assert.notEqual(done.response.status, 'refused', done.response.text);
    assert.ok(seen.requests.some(([request]) => request.sessionId === id && request.actionId === id));
  }
  for (const [submission] of seen.confirmations) assert.deepEqual(submission.actor, { kind: 'customer', id: 'cust-7' });

  // A yes and a no of a member of staff to the gateway's own question: neither is an answer, and the customer's yes still is.
  const bank = await worldOf(t, { wrapActions: seeing(seen) });
  const told = (say: string | TurnInput, actor?: typeof STAFF) => tell(bank, say, { sessionId: 'b', ...(actor ? { actor } : {}) });
  const asked = await told('transfer 500 from my current account to Omar Sample');
  for (const answer of ['yes', 'no', pressOn(asked.response), pressOn(asked.response, 'cancel')]) {
    const held = await told(answer, STAFF);
    assert.equal(held.response.status, 'refused');
    assert.match(held.response.text, /Still waiting for your answer: Transfer money/);
  }
  assert.deepEqual(seen.confirmations.filter(([submission]) => submission.sessionId === 'b'), []);
  assert.equal((await told('yes')).response.status, 'answered');
  assert.equal(carriedOut(seen, 'b', 'payments.domestic_transfer'), 1);
});

test('a yes that is held back by safe mode leaves a write the runtime showed as it was', async (t) => {
  const world = await worldOf(t, { packIds: ['hospitality'] });
  const say = (text: string | TurnInput) => tell(world, text, {}, world.runtime, 'hospitality');
  const mode = (to: 'safe' | 'normal') => world.as('hospitality', () => world.runtime.switches.set(world.scope('hospitality'), { mode: to, by: { kind: 'staff', id: 'ops-1' }, reason: 'drill' }));
  const shown = await say('send housekeeping to my room');
  await mode('safe');
  const held = await say('yes');
  assert.equal(held.response.status, 'refused');
  assert.deepEqual(pressOn(held.response), pressOn(shown.response), 'the same question, with the same id');
  await mode('normal');
  assert.equal((await say(pressOn(shown.response))).response.status, 'answered');
});

test('a negation counts for its own clause: a change that is asked for beside it is not lost, and one that is forbidden is not started', async (t) => {
  const seen: Seen = { requests: [], confirmations: [] };
  const world = await worldOf(t, { packIds: ['bank'], wrapActions: seeing(seen) });
  const hotel = await worldOf(t, { packIds: ['hospitality'], wrapActions: seeing(seen) });
  let session = 0;
  const first = (text: string, of: World = world, pack = 'bank') => tell(of, text, { sessionId: `n-${(session += 1)}` }, of.runtime, pack);
  for (const text of ["don't let anyone use my card, freeze it", "I don't want to lose money, please freeze my card", "I don't have my card any more, freeze it please"]) {
    const told = await first(text);
    assert.equal(told.trace?.routes[0]?.action, 'cards.freeze_card', `${text}: ${told.response.text}`);
    assert.ok(told.response.status === 'needs_confirmation' || told.response.status === 'needs_input', `${text}: the customer is asked, ${told.response.status}`);
  }
  for (const [text, of, pack] of [['do not freeze my card', world, 'bank'], ["don't block my card", world, 'bank'], ['please do not freeze my card', world, 'bank'], ["don't send housekeeping to my room", hotel, 'hospitality'], ['do not cancel my booking', hotel, 'hospitality']] as const) {
    const told = await first(text, of, pack);
    assert.notEqual(told.response.status, 'needs_confirmation', `${text}: ${told.response.text}`);
    assert.ok((told.trace?.routes ?? []).every(({ outcome }) => outcome !== 'confirmation'), text);
  }
  assert.deepEqual(seen.requests.filter(([request, outcome]) => outcome.status === 'executed' && /freeze|housekeeping|cancel/.test(request.actionId)), []);
});
