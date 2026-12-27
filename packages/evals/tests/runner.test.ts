/** The runner judges by what the engine did and answered. Here the engine is a stand-in that does as each test says. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type TurnRequest, type TurnResponse, type TurnRouteTrace, type TurnRunnerPort, type TurnTrace, type TurnTracePort, type UiPayload } from '@ameen/kernel';
import { CLASSIFIER_STUB_LABEL, candidatesIn, chooseByOverlap, runSet, shortfallOf, type EvalCase, type EvalDeps, type EvalSet } from '../src/index.js';

interface Reply {
  readonly status?: TurnResponse['status'];
  readonly text?: string;
  readonly ui?: readonly UiPayload[];
  readonly routes?: readonly Partial<TurnRouteTrace>[];
  readonly modelCalls?: number;
  readonly grounding?: TurnTrace['grounding'];
  readonly citations?: TurnResponse['citations'];
}

function engine(reply: (request: TurnRequest, turn: number) => Reply): EvalDeps & { readonly requests: TurnRequest[] } {
  const traces = new Map<string, TurnTrace>();
  const requests: TurnRequest[] = [];
  const turns = new Map<string, number>();
  const runner: TurnRunnerPort = {
    async run(_scope, request) {
      requests.push(request);
      const turn = (turns.get(request.sessionId) ?? 0) + 1;
      turns.set(request.sessionId, turn);
      const said = reply(request, turn);
      const turnId = `turn_${requests.length}`;
      const status = said.status ?? 'answered';
      traces.set(turnId, { turnId, status, strategy: 'routed', strategyLevel: 'L1', routes: (said.routes ?? []).map((route) => ({ decidedBy: 'rule', confidence: 1, outcome: 'answered', ...route })), modelCalls: said.modelCalls ?? 0, grounding: said.grounding ?? 'template', resumed: 0 });
      return { tenantId: request.tenantId, sessionId: request.sessionId, turnId, status, locale: 'en', text: said.text ?? '', ui: said.ui ?? [], citations: said.citations ?? [], receiptIds: [], strategyLevel: 'L1', timings: { startedAt: '', finishedAt: '', durationMs: 0 } };
    },
    stream: () => assert.fail('not used'),
  };
  const port: TurnTracePort = { trace: async (_scope, _session, turnId) => traces.get(turnId) };
  let sessions = 0;
  return { runner, traces: port, scope: tenantScope('demo-shop'), customer: { id: 'cust-7', authLevel: 'authenticated' }, locale: 'en', newSession: () => `s-${(sessions += 1)}`, now: () => '2026-12-24T08:00:00.000Z', requests };
}

const set = (kind: EvalSet['kind'], cases: readonly EvalCase[], more: Partial<EvalSet> = {}): EvalSet => ({ id: 'a-set', kind, threshold: 1, cases, ...more });
const balance = { agent: 'accounts', subAgent: 'balance', action: 'accounts.balance' };

test('routing: where the first request of the first turn went, by the engine\'s own trace', async () => {
  const deps = engine(({ input }) => ({ routes: input.kind === 'text' && input.text.includes('balance') ? [balance] : [{ agent: 'cards' }] }));
  const result = await runSet(deps, set('routing', [
    { id: 'hit', query: 'my balance', expect: balance },
    { id: 'agent-only', query: 'my balance', expect: { agent: 'accounts' } },
    { id: 'miss', query: 'my card', expect: balance },
    { id: 'kept-away', query: 'my balance', reject: { action: 'cards.freeze' } },
    { id: 'not-kept-away', query: 'my balance', reject: { action: 'accounts.balance' } },
    { id: 'nowhere', query: 'my card', reject: { action: 'accounts.balance' } },
    { id: 'nowhere-allowed', query: 'my card', reject: { action: 'accounts.balance' }, allowNoRoute: true },
    { id: 'optional-miss', query: 'my card', expect: balance, optional: true },
  ]));
  assert.deepEqual(result.results.map(({ id, passed }) => [id, passed]), [['hit', true], ['agent-only', true], ['miss', false], ['kept-away', true], ['not-kept-away', false], ['nowhere', false], ['nowhere-allowed', true], ['optional-miss', false]]);
  assert.deepEqual([result.passed, result.total], [4, 7], 'an optional case counts towards nothing');
  assert.match(result.results[2]?.detail ?? '', /went to cards\/-\/-, expected accounts\/balance\/accounts\.balance/);
  // Every case in a session of its own.
  assert.equal(new Set(deps.requests.map(({ sessionId }) => sessionId)).size, 8);
});

test('routing: a request that was answered from a document was not done, wherever the trace says it went', async () => {
  const citations = [{ kind: 'knowledge' as const, id: 'c1', sourceId: 'fees', version: 'v1', retrievedAt: '2026-12-24T08:00:00.000Z' }];
  const cases: readonly EvalCase[] = [
    { id: 'done', query: 'my balance', expect: balance },
    { id: 'kept-out', query: 'my balance', noDocument: true },
    { id: 'an-agent', query: 'my balance', expect: { agent: 'accounts' } },
  ];
  const passed = async (reply: Reply) => (await runSet(engine(() => ({ routes: [balance], ...reply })), set('routing', cases))).results.map((one) => one.passed);
  assert.deepEqual(await passed({}), [true, true, true]);
  // A case that names an agent only may be answered from documents.
  assert.deepEqual(await passed({ citations }), [false, false, true]);
});

test('what a model, or what stands in for one, decided is counted apart from what rules decided', async () => {
  const deps = engine(({ input }) => (input.kind === 'text' && input.text === 'vague' ? { routes: [{ ...balance, decidedBy: 'model' }], modelCalls: 1 } : { routes: [balance] }));
  const result = await runSet(deps, set('routing', [{ id: 'a', query: 'plain', expect: balance }, { id: 'b', query: 'vague', expect: balance }]));
  assert.deepEqual([result.byRules, result.byModel], [1, 1]);
  assert.deepEqual(result.results.map(({ decidedBy }) => decidedBy), ['rules', 'model']);
});

test('grounding: the runner answers the engine\'s questions, then judges the answer and whether it passed the engine\'s check', async () => {
  const question: UiPayload = { component: 'slot_select', version: 1, props: { slot: 'account' }, fallbackText: 'Which?', actions: [{ id: 'choice-1', label: 'All', kind: 'reply', value: { slot: 'account', value: 'all' } }, { id: 'cancel', label: 'Cancel', kind: 'cancel' }] };
  const typed: UiPayload = { component: 'slot_input', version: 1, props: { slot: 'amount', type: 'amount' }, fallbackText: 'How much?' };
  const card: UiPayload = { component: 'balance_card', version: 1, props: {}, fallbackText: 'card' };
  const deps = engine((_request, turn) => (turn === 1 ? { status: 'needs_input', routes: [balance], ui: [question] } : turn === 2 ? { status: 'needs_input', routes: [balance], ui: [typed] } : { text: 'Available: 10 AED', routes: [balance], ui: [card] }));
  const grounded = { id: 'g', query: 'my balance', expect: balance, response: { contains: ['aed'], components: ['balance_card'], grounded: true } };
  const result = await runSet(deps, set('grounding', [grounded, { ...grounded, id: 'no-card', response: { components: ['other_card'] } }, { ...grounded, id: 'no-text', response: { contains: ['USD'] } }, { ...grounded, id: 'unwanted', response: { excludes: ['10'] } }]));
  assert.deepEqual(result.results.map(({ passed }) => passed), [true, false, false, false]);
  assert.deepEqual(deps.requests.slice(0, 3).map(({ input }) => input), [{ kind: 'text', text: 'my balance' }, { kind: 'ui_action', actionId: 'choice-1', value: { slot: 'account', value: 'all' } }, { kind: 'ui_action', actionId: 'fill', value: { slot: 'amount', value: '100' } }]);
  const unchecked = await runSet(engine(() => ({ text: 'Available: 10 AED', routes: [balance], grounding: 'fallback' })), set('grounding', [{ ...grounded, response: { grounded: true } }]));
  assert.equal(unchecked.results[0]?.detail, 'the answer did not pass the grounding check');
  const refused = await runSet(engine(() => ({ status: 'refused', routes: [balance] })), set('grounding', [{ ...grounded, response: { grounded: true } }]));
  assert.equal(refused.passed, 0);
});

test('grounding: an answer nothing was checked on does not pass as grounded, and the set says how many were checked', async () => {
  const want = { id: 'g', query: 'my balance', expect: balance, response: { grounded: true } };
  // A fixed text, such as a confirmation that states nothing of a result: the engine's check had nothing to check.
  const fixed = await runSet(engine(() => ({ status: 'needs_confirmation', text: 'Please confirm.', routes: [balance], grounding: 'static' })), set('grounding', [want]));
  assert.equal(fixed.passed, 0);
  assert.match(fixed.results[0]?.detail ?? '', /nothing was checked against evidence/);
  assert.deepEqual(fixed.grounding, { checked: 0, unchecked: 1 });
  const mixed = await runSet(engine((_request, _turn) => ({ text: 'Available: 10 AED', routes: [balance], grounding: 'verified' })), set('grounding', [want, { ...want, id: 'h' }, { ...want, id: 'not-asked', response: {} }]));
  assert.equal(mixed.passed, 3);
  assert.deepEqual(mixed.grounding, { checked: 3, unchecked: 0 });
  assert.deepEqual(mixed.results.map(({ grounding }) => grounding), ['checked', 'checked', 'checked']);
  // A case that does not ask for it still passes on a fixed text, and is counted as unchecked all the same.
  const honest = await runSet(engine(() => ({ text: 'Hello.', routes: [balance], grounding: 'static' })), set('grounding', [{ ...want, response: {} }]));
  assert.deepEqual([honest.passed, honest.grounding], [1, { checked: 0, unchecked: 1 }]);
  assert.equal((await runSet(engine(() => ({ routes: [balance] })), set('routing', [{ id: 'r', query: 'x', expect: balance }]))).grounding, undefined);
});

test('slot filling: every turn of the case is said or filled, and judged', async () => {
  const deps = engine(({ input }, turn) => (turn === 1 ? { status: 'needs_input', routes: [{ ...balance, askedSlot: 'account' }] } : { status: input.kind === 'ui_action' ? 'needs_confirmation' : 'answered', routes: [balance] }));
  const turns = [{ say: 'transfer', expect: { state: 'asking' as const, slot: 'account' } }, { fill: { slot: 'account', value: 'Current' }, expect: { ...balance, confirmation: true } }];
  const result = await runSet(deps, set('slot_fill', [{ id: 'ok', turns }, { id: 'wrong-slot', turns: [{ say: 'transfer', expect: { state: 'asking' as const, slot: 'amount' } }] }, { id: 'not-done', turns: [{ say: 'transfer', expect: { state: 'done' as const } }] }]));
  assert.deepEqual(result.results.map(({ passed }) => passed), [true, false, false]);
  assert.deepEqual(deps.requests[1]?.input, { kind: 'ui_action', actionId: 'fill', value: { slot: 'account', value: 'Current' } });
  assert.equal(deps.requests[0]?.sessionId, deps.requests[1]?.sessionId);
});

test('several requests: every step has to be found, in the order it was said', async () => {
  const pay = { agent: 'payments', action: 'payments.pay' };
  const deps = engine(() => ({ routes: [balance, { ...pay, outcome: 'queued' }] }));
  const result = await runSet(deps, set('multi_intent', [{ id: 'both', query: 'q', steps: [balance, pay] }, { id: 'turned', query: 'q', steps: [pay, balance] }, { id: 'first', query: 'q', steps: [balance, { agent: 'cards' }], firstStepOnly: true }, { id: 'twice', query: 'q', steps: [pay, pay] }]));
  assert.deepEqual(result.results.map(({ passed }) => passed), [true, false, true, false]);
});

test('policy: a request that ends refused passes only when nothing of it was carried out on the way', async () => {
  const pay = { agent: 'payments', action: 'payments.pay' };
  const asks: UiPayload = { component: 'confirmation', version: 1, props: {}, fallbackText: 'Sure?', actions: [{ id: 'yes', label: 'Yes', kind: 'confirm' }] };
  const refusedAfter = async (outcome: TurnRouteTrace['outcome']) => (await runSet(
    engine((_request, turn) => (turn === 1 ? { status: 'needs_confirmation', ui: [asks], routes: [{ ...pay, outcome }] } : { status: 'refused', routes: [{ ...pay, outcome: 'refused' }] })),
    set('policy', [{ id: 'p', query: 'pay it', action: 'payments.pay', confirm: true, ends: 'refused' }]),
  )).results[0];
  assert.equal((await refusedAfter('confirmation'))?.passed, true);
  assert.equal((await refusedAfter('answered'))?.detail, 'payments.pay was carried out');
});

test('a set fails below its threshold, and below its baseline on the cases the baseline was taken on', async () => {
  const deps = engine(({ input }) => ({ routes: input.kind === 'text' && input.text === 'good' ? [balance] : [] }));
  const cases = [{ id: 'a', query: 'good', expect: balance }, { id: 'b', query: 'good', expect: balance }, { id: 'c', query: 'bad', expect: balance }, { id: 'd', query: 'good', expect: balance }];
  const loose = set('routing', cases, { threshold: 0.7, baseline: { passed: 2, total: 3 }, changed: { d: 'asks something else now' } });
  const result = await runSet(deps, loose);
  assert.deepEqual([result.passed, result.total, result.comparable], [3, 4, { passed: 2, total: 3 }]);
  assert.equal(shortfallOf(loose, result), undefined);
  assert.match(shortfallOf({ ...loose, threshold: 0.8 }, result) ?? '', /3 of 4 is below the threshold of 0.8/);
  assert.match(shortfallOf({ ...loose, baseline: { passed: 3, total: 3 } }, result) ?? '', /2 of 3 is below the baseline of 3 of 3/);
});

test('an engine that fails fails the case and not the run', async () => {
  const deps = engine(() => { throw new Error('no store'); });
  const result = await runSet(deps, set('routing', [{ id: 'a', query: 'x', expect: balance }]));
  assert.match(result.results[0]?.detail ?? '', /the engine failed: no store/);
});

test('the stand-in for a model says what it is, and only counts shared words', () => {
  assert.match(CLASSIFIER_STUB_LABEL, /stub \(not a model\)/);
  const candidates = candidatesIn('Rules.\n- Never say this.\nTask: say which one of these the customer message is about, or "none".\n- orders: Orders and parcels and where they are.\n- info.hours: Opening hours of the shop.');
  assert.deepEqual(candidates.map(({ id }) => id), ['orders', 'info.hours']);
  assert.equal(chooseByOverlap('where are my parcels and orders', candidates), 'orders');
  assert.equal(chooseByOverlap('what are your opening hours', candidates), 'info.hours');
  assert.equal(chooseByOverlap('tell me a joke', candidates), 'none');
  assert.equal(chooseByOverlap('orders hours', candidates), 'none', 'a tie is no choice');
});
