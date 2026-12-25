/**
 * Masking holds whatever the order of the rules and however the result is mapped: every rule
 * names a place in the result as it was received, and a mapping cannot carry a masked value to a
 * place no rule covers.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope, type ActionOutcome, type JsonObject, type JsonValue, type MaskRule } from '@ameen/kernel';
import { REDACTED } from '../src/index.js';
import { applyMasks, compileMasks } from '../src/mask.js';
import { ADMIN, CARD, EMAIL, LOOKUP, LOOKUP_BINDING, NATIONAL_ID, SHOP, bench, everythingKept, reply, type Bench } from './fakes.js';

const masked = (rules: readonly MaskRule[], value: JsonValue): JsonValue => applyMasks(cryptoRegistry, compileMasks(rules), value);
const drop = (path: string): MaskRule => ({ path, strategy: 'drop' });
const redact = (path: string): MaskRule => ({ path, strategy: 'redact' });
const stageOf = (made: Bench, outcome: ActionOutcome): string => {
  const receipt = made.ledger.receipt(outcome.receiptId) as unknown as JsonObject;
  return `${String(receipt['stage'])}/${String(receipt['outcome'])}/${String(receipt['errorCode'])}`;
};

test('every mask rule names a place in the result as it was received: removing one item moves no other rule', () => {
  assert.deepEqual(masked([drop('/c/0'), drop('/c/1')], { c: ['secret-a', 'secret-b', 'public'] }), { c: ['public'] });
  assert.deepEqual(masked([drop('/c/1'), drop('/c/0')], { c: ['secret-a', 'secret-b', 'public'] }), { c: ['public'] });
  assert.deepEqual(masked([drop('/c/0'), redact('/c/2')], { c: ['secret-a', 'public', 'secret-c'] }), { c: ['public', REDACTED] });
  assert.deepEqual(masked([redact('/c/2'), drop('/c/0')], { c: ['secret-a', 'public', 'secret-c'] }), { c: ['public', REDACTED] });
  assert.deepEqual(masked([drop('/c/0'), { path: '/c/1/card', strategy: 'partial' }, drop('/c/2')], { c: ['x', { card: CARD }, 'y', 'public'] }), { c: [{ card: '****1111' }, 'public'] });
  assert.deepEqual(masked([drop('/rows/0'), drop('/rows/*/secret')], { rows: [{ secret: 1 }, { secret: 2, open: 3 }] }), { rows: [{ open: 3 }] });

  // Two rules on one place: the one that hides more decides, in either order.
  for (const rules of [[{ path: '/a', strategy: 'partial' }, drop('/a')], [drop('/a'), { path: '/a', strategy: 'partial' }]] as const) assert.deepEqual(masked(rules, { a: CARD, b: 1 }), { b: 1 });
  for (const rules of [[{ path: '/a', strategy: 'partial' }, redact('/a')], [redact('/a'), { path: '/a', strategy: 'partial' }]] as const) assert.deepEqual(masked(rules, { a: CARD }), { a: REDACTED });

  // A digest is of what was received, not of what another rule left there.
  const whole = masked([{ path: '/a', strategy: 'hash' }], { a: { card: CARD } });
  assert.deepEqual(masked([redact('/a/card'), { path: '/a', strategy: 'hash' }], { a: { card: CARD } }), whole);
  assert.deepEqual(masked([{ path: '/a', strategy: 'hash' }, redact('/a/card')], { a: { card: CARD } }), whole);
});

test('the rules of the action and of the binding are applied together, to the same result', async () => {
  const made = bench();
  await made.installConnector();
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: [drop('/lines/0')] });
  await made.installBinding({ ...LOOKUP_BINDING, settings: { resultMasking: [{ path: '/lines/1/note', strategy: 'redact' }] } });
  made.system.instead = () => reply(200, { lines: [{ note: 'first' }, { note: NATIONAL_ID }, { note: 'third' }] });
  const outcome = await made.request();
  assert.deepEqual((outcome as Extract<ActionOutcome, { status: 'executed' }>).result, { lines: [{ note: REDACTED }, { note: 'third' }] });
});

test('a mapping cannot read a masked value into another place: the rules are applied before it as well as after', async () => {
  const made = bench();
  await made.installConnector();
  await made.installBinding({ ...LOOKUP_BINDING, resultMapping: [{ to: '/note', template: 'card {{/customer/card}} of {{/customer/email}}' }, { to: '/who', from: '/customer' }, { to: '/id', from: '/customer/nationalId' }, { to: '/status', from: '/status' }] });
  const outcome = await made.request();
  assert.equal(outcome.status, 'executed');
  assert.deepEqual((outcome as Extract<ActionOutcome, { status: 'executed' }>).result, { note: `card ****1111 of ${REDACTED}`, who: { id: 'cust-7', email: REDACTED, card: '****1111' }, status: 'paid' });
  const kept = everythingKept(made, [outcome]);
  for (const secret of [CARD, EMAIL, NATIONAL_ID]) assert.equal(kept.includes(secret), false, secret);
});

test('a mapping that renames a masked field and also copies it elsewhere is not accepted, at approval or at use', async () => {
  const system = { kunde: { karte: CARD, name: 'Pat' }, konto: { card: CARD }, status: 'paid' };
  const leaks: readonly JsonObject[][] = [
    [{ to: '/customer/card', from: '/kunde/karte' }, { to: '/note', from: '/kunde/karte' }],
    [{ to: '/customer/card', from: '/kunde/karte' }, { to: '/note', template: 'card {{/kunde/karte}}' }],
    [{ to: '/customer/card', from: '/kunde/karte' }, { to: '/all', from: '/kunde' }],
    [{ to: '/customer', from: '/konto' }, { to: '/copy', from: '/konto/card' }],
  ];
  for (const resultMapping of leaks) {
    const made = bench();
    await made.installConnector();
    // The action's rules are not known when a binding is proposed; they are when it is used.
    await made.installBinding({ ...LOOKUP_BINDING, resultMapping } as never);
    made.system.instead = () => reply(200, system);
    const outcome = await made.request();
    assert.equal(stageOf(made, outcome), 'binding/refused/binding_missing', JSON.stringify(resultMapping));
    assert.equal(made.system.gets(), 0, 'nothing was fetched under a mapping that would show it');
    // With the same rule as the binding's own, the proposal itself is refused.
    const own = { ...LOOKUP_BINDING, resultMapping, settings: { resultMasking: [{ path: '/customer/card', strategy: 'partial' }] } };
    await assert.rejects(made.gateway.bindings.propose(tenantScope(SHOP), own as never, ADMIN), { code: 'validation_failed' });
  }

  // Renaming alone, copying something larger to a place whose part is masked, and reading what is not masked are all fine.
  const fine = bench();
  await fine.installConnector();
  await fine.installBinding({ ...LOOKUP_BINDING, resultMapping: [{ to: '/customer', from: '/konto' }, { to: '/customer/card', from: '/kunde/karte' }, { to: '/status', from: '/status' }, { to: '/name', from: '/kunde/name' }] });
  fine.system.instead = () => reply(200, system);
  assert.deepEqual(((await fine.request()) as Extract<ActionOutcome, { status: 'executed' }>).result, { customer: { card: '****1111' }, status: 'paid', name: 'Pat' });
});
