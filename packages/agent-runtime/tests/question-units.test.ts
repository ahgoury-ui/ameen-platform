/** The one question of a session, by itself: when it counts as open, and what a message is to it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closed, openedFor, sealed, verdictOn, type Said } from '../src/question.js';
import type { Dialogue, OpenQuestion, TurnContext } from '../src/types.js';

const SHOWN = Date.parse('2026-12-24T08:00:05.000Z');
const question = (kind: OpenQuestion['kind'], changes: Partial<OpenQuestion> = {}): OpenQuestion => ({ id: 'qabc', kind, turnId: 't1', shownAt: SHOWN, action: 'orders.note', digest: 'd', customerId: 'cust-7', ...changes });
const base: Dialogue = { expiresAt: SHOWN + 900_000, queue: ['and then this'], offered: ['r1'], signals: ['s'] };
const PROPOSAL = { action: 'orders.note', args: { note: 'x' }, level: 'L3', decidedBy: 'score' } as unknown as NonNullable<Dialogue['proposal']>;
const PENDING = { token: 'cfm_tttttttttttttttttttt1', action: 'orders.cancel', expiresAt: '2026-12-24T08:10:00.000Z', level: 'L3' } as unknown as NonNullable<Dialogue['pending']>;
const FILLING = { action: 'orders.status', slots: {}, asked: 'order', decidedBy: 'score' } as unknown as NonNullable<Dialogue['filling']>;
const withProposal: Dialogue = { ...base, question: question('proposal'), proposal: PROPOSAL };
const withPending: Dialogue = { ...base, question: question('confirmation'), pending: PENDING };
const withFilling: Dialogue = { ...base, question: question('slot'), filling: FILLING };

test('what a session holds open counts only when the last turn that ended the ordinary way showed it', () => {
  for (const dialogue of [withProposal, withPending, withFilling]) {
    assert.deepEqual(openedFor({ dialogue, last: 't1' }, SHOWN + 1), { dialogue });
    // Another turn ended since, by whatever route, or none ever ended the ordinary way; or the dialogue ran out.
    for (const record of [{ dialogue, last: 't2' }, { dialogue }, { dialogue: { ...dialogue, expiresAt: SHOWN }, last: 't1' }]) {
      const opened = openedFor(record, SHOWN + 1);
      assert.deepEqual(opened.dialogue, { expiresAt: record.dialogue.expiresAt, queue: [], offered: ['r1'], signals: ['s'] });
      assert.deepEqual(opened.orphan, dialogue.pending, 'a confirmation of the gateway that was dropped so is handed back, to be closed there');
    }
  }
  // Something open without a question is open by nobody's reply.
  for (const stray of [{ ...base, proposal: PROPOSAL }, { ...base, pending: PENDING }, { ...base, filling: FILLING }]) assert.deepEqual(openedFor({ dialogue: stray, last: 't1' }, SHOWN + 1).dialogue, closed(stray));
  assert.deepEqual(openedFor({ dialogue: base, last: 't9' }, SHOWN + 1), { dialogue: base }, 'with nothing open, what waits and what was offered stay');
});

test('a turn that ends the ordinary way stamps the question with itself, and keeps a question only with what it asks about', () => {
  for (const dialogue of [withProposal, withPending, withFilling]) {
    const kept = sealed(dialogue, 't5', SHOWN + 60_000);
    assert.deepEqual(kept.question, { ...dialogue.question, turnId: 't5', shownAt: SHOWN + 60_000 });
    assert.deepEqual([kept.proposal, kept.pending, kept.filling], [dialogue.proposal, dialogue.pending, dialogue.filling]);
    assert.deepEqual(kept.queue, ['and then this']);
  }
  for (const broken of [{ ...base, proposal: PROPOSAL }, { ...withProposal, question: question('confirmation') }, { ...base, question: question('slot') }, { ...withPending, question: question('proposal') }]) {
    assert.deepEqual(sealed(broken, 't5', SHOWN), { expiresAt: base.expiresAt, queue: [], offered: ['r1'], signals: ['s'] });
  }
});

const ctxOf = (dialogue: Dialogue, receivedAt = SHOWN + 1000, sawLast: string | null = 't1'): TurnContext => ({ dialogue, ...(sawLast === null ? {} : { sawLast }), request: { receivedAt: new Date(receivedAt).toISOString() } }) as unknown as TurnContext;
const typed = (text: string): Said => ({ text });
const pressed = (press: NonNullable<Said['press']>): Said => ({ text: '', press });

test('what a message is to the open question: one table', () => {
  const rows: readonly (readonly [string, Dialogue, Said, ReturnType<typeof verdictOn>, TurnContext?])[] = [
    ['a typed yes after the reply', withProposal, typed('yes'), { as: 'answer', accepted: true }],
    ['a typed yes that was received before the reply was ready', withProposal, typed('yes'), { as: 'early' }, ctxOf(withProposal, SHOWN - 1)],
    ['a typed yes that arrived while another turn was the last', withProposal, typed('ok'), { as: 'early' }, ctxOf(withProposal, SHOWN + 1000, 't0')],
    ['a typed yes that arrived when no turn had ended', withPending, typed('ok'), { as: 'early' }, ctxOf(withPending, SHOWN + 1000, null)],
    ['a typed no, whenever it comes', withProposal, typed('no'), { as: 'answer', accepted: false }, ctxOf(withProposal, SHOWN - 1, 't0')],
    ['anything else', withProposal, typed('when are you open'), { as: 'new' }],
    ['a press with the id', withProposal, pressed({ confirm: true, question: 'qabc' }), { as: 'answer', accepted: true }],
    ['a press to cancel with the id', withPending, pressed({ cancel: true, question: 'qabc' }), { as: 'answer', accepted: false }],
    ['a press with the id that was sent early: the id says what it answers', withProposal, pressed({ confirm: true, question: 'qabc' }), { as: 'answer', accepted: true }, ctxOf(withProposal, SHOWN - 1, 't0')],
    ['a press without an id', withProposal, pressed({ confirm: true }), { as: 'stale' }],
    ['a press with another id', withPending, pressed({ confirm: true, question: 'qabd' }), { as: 'stale' }],
    ['a press to cancel with another id', withProposal, pressed({ cancel: true, question: 'qold' }), { as: 'stale' }],
    ['a press to confirm when nothing is open', base, pressed({ confirm: true, question: 'qabc' }), { as: 'stale' }],
    ['the token of the gateway', withPending, pressed({ confirm: true, token: PENDING.token }), { as: 'answer', accepted: true }],
    ['the token, declined', withPending, pressed({ token: PENDING.token }), { as: 'answer', accepted: false }],
    ['another token', withPending, pressed({ confirm: true, token: 'cfm_other' }), { as: 'stale' }],
    ['a token while a write of the runtime waits', withProposal, pressed({ confirm: true, token: PENDING.token }), { as: 'stale' }],
    ['a value for the question that asks for one', withFilling, typed('ab-1001'), { as: 'answer' }],
    ['a pressed value', withFilling, pressed({ slot: 'order', value: 'ab-1001' }), { as: 'answer' }],
    ['a pressed value while a yes is asked for', withProposal, pressed({ slot: 'order', value: 'ab-1001' }), { as: 'new' }],
    ['a yes while a value is asked for is no assent to anything', withFilling, typed('yes'), { as: 'answer' }],
    ['a press on another action', withProposal, pressed({ choose: 'orders.cancel' }), { as: 'new' }],
    ['a yes when nothing is open', base, typed('yes'), { as: 'new' }],
  ];
  for (const [name, dialogue, said, verdict, ctx] of rows) assert.deepEqual(verdictOn(ctx ?? ctxOf(dialogue), said), verdict, name);
});
