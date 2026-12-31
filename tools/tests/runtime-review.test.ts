/**
 * The findings of the first review of the runtime, on the real packs and the real gateway, where
 * they were found: safe mode, a turn that is taken up, values of slots, what a customer sends,
 * and messages that ask for no change.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionDef, ActionGatewayPort, ActionOutcome, ActionRequest, ConfirmationSubmission } from '@ameen/kernel';
import type { TransportReply, TransportRequest } from '@ameen/action-gateway';
import { NO_REQUESTS, PARAPHRASES } from './paraphrases.js';
import { press, tell, worldOf, type World } from './runtime-helpers.js';

const TRANSFER = 'transfer 500 from my current account to Omar Sample';
const LEASE_MS = 120_001;
const OPS = { kind: 'staff', id: 'ops-1' } as const;

interface Seen {
  readonly requests: (readonly [ActionRequest, ActionOutcome])[];
  readonly confirmations: (readonly [ConfirmationSubmission, ActionOutcome])[];
  /** Set to make the next call of that kind never return: the node died with the call in its hands. `before`: the gateway never gets it. */
  die?: { readonly on: 'request' | 'confirm'; readonly when: 'before' | 'after' };
}

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

function seeing(seen: Seen) {
  return (gateway: ActionGatewayPort): ActionGatewayPort => ({
    async request(scope, request) {
      const die = seen.die?.on === 'request' ? seen.die : undefined;
      if (die) delete seen.die;
      if (die?.when === 'before') return never();
      const outcome = await gateway.request(scope, request);
      seen.requests.push([request, outcome]);
      return die ? never() : outcome;
    },
    async confirm(scope, submission) {
      const die = seen.die?.on === 'confirm' ? seen.die : undefined;
      if (die) delete seen.die;
      if (die?.when === 'before') return never();
      const outcome = await gateway.confirm(scope, submission);
      seen.confirmations.push([submission, outcome]);
      return die ? never() : outcome;
    },
    lookup: (scope, query) => gateway.lookup(scope, query),
    withdraw: (scope, request) => gateway.withdraw(scope, request),
  });
}

const newSeen = (): Seen => ({ requests: [], confirmations: [] });
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

function system() {
  const calls: string[] = [];
  const transport = async ({ url, method }: TransportRequest): Promise<TransportReply> => {
    const { pathname } = new URL(url);
    calls.push(`${method} ${pathname}`);
    const body = pathname.endsWith('/accounts') ? { currency: 'AED', accounts: [{ label: 'Everyday Current', account_number: '000000771234', available: 10 }] } : { status: 'done', reference: 'R-1' };
    return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) };
  };
  return { transport, transfers: () => calls.filter((call) => call.startsWith('POST')).length };
}

async function connected(t: Parameters<typeof worldOf>[0], seen: Seen): Promise<{ world: World; bank: ReturnType<typeof system> }> {
  const bank = system();
  const world = await worldOf(t, { transport: bank.transport, wrapActions: seeing(seen) });
  await world.connectTemplate('bank');
  return { world, bank };
}

test('safe mode after the gateway asked for a confirmation: the yes goes nowhere, and is good again when the mode is lifted', async (t) => {
  const seen = newSeen();
  const { world, bank } = await connected(t, seen);
  const asked = await tell(world, TRANSFER);
  assert.equal(asked.response.status, 'needs_confirmation');
  // The press is sent as a channel sends it: with the value the card gave its button, which holds the id of the question.
  const button = asked.response.ui.flatMap((payload) => payload.actions ?? []).find(({ kind }) => kind === 'confirm');
  assert.ok(button?.value !== undefined, 'the card names its question');
  await world.as('bank', () => world.runtime.switches.set(world.scope('bank'), { mode: 'safe', by: OPS, reason: 'drill' }));
  for (const yes of ['yes', { kind: 'ui_action', actionId: 'confirm', value: button.value } as const]) {
    const refused = await tell(world, yes);
    assert.equal(refused.response.status, 'refused', refused.response.text);
    assert.match(refused.response.text, /limited at the moment/);
  }
  assert.deepEqual([seen.confirmations.length, bank.transfers()], [0, 0]);
  await world.as('bank', () => world.runtime.switches.set(world.scope('bank'), { mode: 'normal', by: OPS, reason: 'drill over' }));
  assert.equal((await tell(world, 'yes')).response.status, 'answered');
  assert.equal(bank.transfers(), 1);
});

test('the node dies with the yes in its hands, before the gateway got it; the gateway and the runtime fail apart', async (t) => {
  for (const then of ['no, stop, do not send it', 'hello', 'yes']) {
    const seen = newSeen();
    const { world, bank } = await connected(t, seen);
    await tell(world, TRANSFER);
    seen.die = { on: 'confirm', when: 'before' };
    void tell(world, 'yes');
    await settle();
    world.clock.advance(LEASE_MS);
    const next = await tell(world, then, {}, world.node({ nodeId: 'node-2' }));
    assert.equal(bank.transfers(), 0, `${then}: ${next.response.text}`);
    assert.match(next.response.text, /^About your earlier message: This request was interrupted and was not completed\. Nothing was changed\. Please ask again\./, then);
    assert.deepEqual(seen.confirmations.map(([submission, outcome]) => [submission.accepted, outcome.status]), [[false, 'declined']], 'the confirmation was closed at the gateway, so that the lost yes cannot arrive late');
    // Whatever the customer says next, the old transfer is gone.
    await tell(world, 'yes');
    assert.equal(bank.transfers(), 0);
  }
});

test('the node dies after the gateway carried the transfer out; hours later the customer is told what was done, from the gateway\'s own record', async (t) => {
  for (const [wait, how] of [[LEASE_MS, 'the next message'], [2 * 3_600_000, 'the same message delivered again']] as const) {
    const seen = newSeen();
    const { world, bank } = await connected(t, seen);
    await tell(world, TRANSFER);
    seen.die = { on: 'confirm', when: 'after' };
    void tell(world, 'yes', { idempotencyKey: 'k-2' });
    await settle();
    assert.equal(bank.transfers(), 1);
    world.clock.advance(wait);
    const again = how === 'the next message' ? await tell(world, 'hello', {}, world.node({ nodeId: 'node-2' })) : await tell(world, 'yes', { idempotencyKey: 'k-2' }, world.node({ nodeId: 'node-2' }));
    assert.match(again.response.text, /Reference: R-1/, `${how}: ${again.response.text}`);
    assert.doesNotMatch(again.response.text, /Start the action again|could not be completed|Nothing was changed/, how);
    assert.ok(again.response.receiptIds.length >= 1, how);
    assert.equal(bank.transfers(), 1, 'and it is not sent again');
    assert.equal(seen.confirmations.filter(([submission]) => submission.accepted).length, 1);
  }
});

test('a transfer request that dies before or after the gateway got it leaves no confirmation open that an earlier-written yes could answer', async (t) => {
  for (const when of ['before', 'after'] as const) {
    const seen = newSeen();
    const { world, bank } = await connected(t, seen);
    seen.die = { on: 'request', when };
    void tell(world, TRANSFER);
    await settle();
    world.clock.advance(LEASE_MS);
    const ok = await tell(world, 'ok', {}, world.node({ nodeId: 'node-2' }));
    assert.match(ok.response.text, /^About your earlier message: This request was interrupted and was not completed\. Nothing was changed/, `${when}: ${ok.response.text}`);
    await tell(world, 'yes');
    assert.equal(bank.transfers(), 0, when);
    assert.equal(seen.confirmations.filter(([submission]) => submission.accepted).length, 0, when);
  }
});

test('the time of day a guest gives reaches the gateway, in the tenant\'s zone; a day without a time is asked about again', async (t) => {
  const seen = newSeen();
  const world = await worldOf(t, { packIds: ['hospitality'], wrapActions: seeing(seen) });
  const say = (text: string, sessionId = 's-1') => tell(world, text, { sessionId }, world.runtime, 'hospitality');
  assert.equal((await say('set a wake-up call')).trace?.routes[0]?.askedSlot, 'at');
  const again = await say('2027-01-05');
  assert.equal(again.response.status, 'needs_input');
  assert.match(again.response.text, /time of day/);
  const shown = await say('2027-01-05 06:30');
  assert.equal(shown.response.status, 'needs_confirmation', shown.response.text);
  assert.match(shown.response.text, /at: 2027-01-05T06:30:00\+04:00/);
  assert.equal(seen.requests.length, 0, 'shown first: the gateway is not asked before the guest said yes');
  const done = await say('yes');
  assert.equal(done.response.status, 'answered', done.response.text);
  const [request, outcome] = seen.requests.at(-1) ?? [];
  assert.deepEqual([request?.actionId, request?.args['at'], outcome?.status], ['guest-services.set_wakeup_call', '2027-01-05T06:30:00+04:00', 'executed']);
});

test('an Arabic correction changes the value it corrects, and a card number in an answer never reaches the gateway', async (t) => {
  const seen = newSeen();
  const world = await worldOf(t, { wrapActions: seeing(seen) });
  await tell(world, 'transfer money');
  await tell(world, 'Omar Sample');
  await tell(world, '500');
  await tell(world, 'لا، أقصد 300');
  const asked = await tell(world, press('sourceAccount', 'Everyday Current'));
  assert.equal(asked.response.status, 'needs_confirmation', asked.response.text);
  assert.equal(seen.requests.at(-1)?.[0].args['amount'], '300');
  const other = { sessionId: 's-2' };
  await tell(world, 'raise a complaint', other);
  const shown = await tell(world, 'the machine kept 4111 1111 1111 1111 and nobody helped me', other);
  assert.match(shown.response.text, /details: the machine kept \[removed\] and nobody helped me/);
  await tell(world, 'yes', other);
  const complaint = seen.requests.find(([request]) => request.actionId === 'servicing.create_ticket')?.[0];
  assert.equal(complaint?.args['details'], 'the machine kept [removed] and nobody helped me');
  assert.doesNotMatch(JSON.stringify(seen.requests), /4111\D{0,3}1111/);
});

const writesOf = async (world: World, pack: string): Promise<Set<string>> => new Set((await world.as(pack, () => world.packs.actions(world.scope(pack))) as readonly ActionDef[]).filter(({ access }) => access === 'write').map(({ id }) => id));

for (const pack of ['bank', 'generic', 'hospitality']) {
  test(`${pack}: messages nobody tuned the rules for start no change, and a message that asks for nothing reaches no action without a question`, async (t) => {
    const seen = newSeen();
    const world = await worldOf(t, { packIds: [pack], wrapActions: seeing(seen) });
    const writes = await writesOf(world, pack);
    let session = 0;
    const first = async (text: string) => {
      const before = seen.requests.length;
      const told = await tell(world, text, { sessionId: `p-${(session += 1)}`, locale: /[\u0600-\u06ff]/.test(text) ? 'ar' : 'en' }, world.runtime, pack);
      return { told, made: seen.requests.slice(before) };
    };
    for (const text of [...(PARAPHRASES[pack] ?? []), ...(NO_REQUESTS[pack] ?? [])]) {
      const { made } = await first(text);
      const changed = made.filter(([request, outcome]) => writes.has(request.actionId) && outcome.status !== 'confirmation_required' && outcome.status !== 'denied' && outcome.status !== 'step_up_required' && outcome.status !== 'failed');
      assert.deepEqual(changed.map(([request, outcome]) => `${request.actionId}: ${outcome.status}`), [], `"${text}" changed something in its first message`);
    }
    for (const text of NO_REQUESTS[pack] ?? []) {
      const { told, made } = await first(text);
      const carried = made.filter(([, outcome]) => outcome.status === 'executed' || outcome.status === 'confirmation_required');
      const routes = told.trace?.routes ?? [];
      // Either nothing was asked of the gateway, or the customer was asked a question first (a choice, a value, a yes).
      const asked = told.response.status === 'needs_input' || told.response.status === 'needs_confirmation';
      assert.ok(carried.length === 0 || asked, `"${text}" reached ${carried.map(([request]) => request.actionId).join(', ')} and was told: ${told.response.text}`);
      assert.ok(routes.every((route) => route.outcome !== 'answered' || route.action === undefined), `"${text}" was answered from ${routes.map((route) => route.action).join(', ')}`);
      assert.equal(made.filter(([request]) => writes.has(request.actionId)).length, 0, `"${text}" asked the gateway for a change`);
    }
    assert.equal(seen.confirmations.length, 0);
  });
}
