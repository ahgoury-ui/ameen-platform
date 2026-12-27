/** The gate and the last check of an answer, each by itself: what they decide when nothing before them has decided it already. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionDef, AutonomyLevel, JsonObject } from '@ameen/kernel';
import { compose } from '../src/compose.js';
import { Halted, alwaysAsked, permit } from '../src/gate.js';
import { createEvidence } from '../src/grounding/evidence.js';
import { BY_RULES, DEFAULT_LIMITS, type Part, type RuntimeMode, type TurnContext } from '../src/types.js';
import { ACTIONS, audits, harness } from './harness.js';

const action = (id: string): ActionDef => ACTIONS.find((one) => one.id === id) as ActionDef;

function contextOf(now: RuntimeMode, began: RuntimeMode = 'normal', ceiling: AutonomyLevel = 'L3'): TurnContext {
  const audited: JsonObject[] = [];
  return {
    modeNow: async () => now, mode: began, ceiling, now: () => 1000, attemptAt: 0, limits: DEFAULT_LIMITS, noModel: false, options: { model: {} }, locale: 'en', turnId: 't', modelCalls: 0, systemTexts: [], tokens: [],
    evidence: createEvidence(), grounding: 'static', audited, audit: async (_type: string, _subject: string, data: JsonObject) => void audited.push(data),
    view: { home: () => ({ agent: { id: 'orders', ceiling: 'L3' } }) }, request: { customer: { id: 'cust-7', authLevel: 'authenticated' } },
  } as unknown as TurnContext;
}

test('the gate: a write needs the customer\'s yes unless the gateway always asks itself; the mode of this moment decides, not the mode the turn began in', async () => {
  const note = { action: action('orders.note'), level: 'L3' as const, chosenBy: BY_RULES };
  const cancel = { action: action('orders.cancel'), level: 'L3' as const, chosenBy: BY_RULES };
  assert.deepEqual([alwaysAsked(note.action), alwaysAsked(cancel.action), alwaysAsked(action('orders.list'))], [false, true, false]);
  const normal = contextOf('normal');
  assert.equal(await permit(normal, { kind: 'write', ...note }), 'assent');
  assert.equal(await permit(normal, { kind: 'write', ...note, assented: true }), undefined);
  assert.equal(await permit(normal, { kind: 'write', ...cancel }), undefined, 'the gateway asks: its question is the assent');
  assert.equal(await permit(normal, { kind: 'accept', ...cancel }), undefined);
  assert.equal(await permit(normal, { kind: 'model' }), undefined);
  assert.equal(await permit(normal, { kind: 'write', ...cancel, level: 'L4' }), 'ceiling', 'no mandate is checked here');
  assert.equal(await permit(contextOf('normal', 'normal', 'L1'), { kind: 'write', ...cancel }), 'ceiling');
  // A change a model chose needs a pass, and one that lost who chose it on its way is not sent either.
  for (const op of [{ kind: 'write', ...cancel }, { kind: 'accept', ...cancel }, { kind: 'write', ...note, assented: true }] as const) {
    for (const chosenBy of [{ by: 'model' }, { by: 'model', pass: 'any' }, undefined] as const) assert.equal(await permit(normal, { ...op, chosenBy } as never), 'model', `${op.kind} ${JSON.stringify(chosenBy)}`);
  }
  // Switched to safe after the turn began.
  const safe = contextOf('safe');
  for (const op of [{ kind: 'write', ...note, assented: true }, { kind: 'write', ...cancel }, { kind: 'accept', ...cancel }, { kind: 'model' }] as const) assert.equal(await permit(safe, op), 'mode', op.kind);
  assert.equal(await permit(safe, { kind: 'decline' }), undefined, 'a no changes nothing and passes');
  assert.equal(await permit(safe, { kind: 'lookup' }), undefined);
  assert.equal(await permit(safe, { kind: 'read', action: action('info.hours'), level: 'L0', chosenBy: BY_RULES }), undefined, 'what needs no model and changes nothing stays');
  for (const op of [{ kind: 'decline' }, { kind: 'lookup' }, { kind: 'model' }, { kind: 'write', ...cancel }] as const) await assert.rejects(permit(contextOf('stopped'), op), Halted);
  // Past the time a turn may take, nothing further is started.
  const late = { ...contextOf('normal'), now: () => DEFAULT_LIMITS.turnTimeoutMs + 1 } as TurnContext;
  assert.equal(await permit(late, { kind: 'read', action: action('orders.list'), level: 'L1', chosenBy: BY_RULES }), 'timeout');
});

const part = (text: string, more: Partial<Part> = {}): Part => ({ route: { decidedBy: 'none', confidence: 0 }, outcome: 'answered', status: 'answered', level: 'L0', text, ui: [], citations: [], receiptIds: [], ...more });

test('the built text is checked every time, also when no result stands behind it; what does not pass is not sent', async () => {
  const ctx = contextOf('normal');
  ctx.evidence.addText('Opening hours. Here is what I found.');
  assert.equal(await compose(ctx, [part('Opening hours')], ''), 'Opening hours');
  assert.equal(ctx.grounding, 'static');
  // A fixed text that states a figure no evidence holds: a mistake of the engine or a pack, caught here.
  const bad = contextOf('normal');
  bad.evidence.addText('Opening hours. Here is what I found.');
  assert.equal(await compose(bad, [part('Opening hours: 999 AED fee')], ''), 'Here is what I found.');
  assert.equal(bad.grounding, 'fallback');
  assert.match(String((bad as unknown as { audited: JsonObject[] }).audited[0]?.['reason']), /^built:ungrounded:/);
  // Characters without a shape are taken out before the check, and the checked text is the text that is sent.
  const hidden = contextOf('normal');
  hidden.evidence.addText('Total 250 AED');
  assert.equal(await compose(hidden, [part('Total 2\u200b50 AED', { result: {} })], ''), 'Total 250 AED');
  assert.equal(hidden.grounding, 'template');
});

test('no record at the gateway means "never arrived" only while the gateway is sure to still keep its records', async () => {
  for (const [wait, text] of [[120_001, /Nothing was changed/], [25 * 3_600_000, /It is not known whether this was carried out: Add a note/]] as const) {
    const h = harness({ lookup: () => ({ state: 'none' }), runtime: { limits: { sessionMs: 72 * 3_600_000 } } });
    await h.tell('order note: leave it at the door');
    h.storage.failAt = h.storage.writes + 6;
    await h.tell('yes', { idempotencyKey: 'm-1' });
    h.storage.failAt = undefined;
    h.clock.advance(wait);
    const taken = await h.tell('yes', { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2', limits: { sessionMs: 72 * 3_600_000 } }));
    assert.match(taken.response.text, text, `after ${wait} ms`);
    assert.equal(h.requests.length, 1);
    assert.equal(audits(h, 'runtime.turn.completed').length >= 1, true);
  }
});
