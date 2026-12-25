/**
 * Masking holds whatever the order of the rules and however the result is mapped: every rule
 * names a place in the result as it was received, and a mapping cannot carry a masked value to a
 * place no rule covers.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { cryptoRegistry, tenantScope, type ActionOutcome, type JsonObject, type JsonValue, type MaskRule } from '@ameen/kernel';
import { REDACTED } from '../src/index.js';
import { Hidden, applyMasks, compileMasks, mark, reveal } from '../src/mask.js';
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

/** One request for an answer of the system, under rules of the action, rules of the binding and a mapping. */
async function through(answer: JsonValue, actionMasks: readonly MaskRule[], resultMapping: readonly JsonObject[], ownMasks: readonly MaskRule[] = []): Promise<JsonValue> {
  const made = bench();
  await made.installConnector();
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: actionMasks });
  await made.installBinding({ ...LOOKUP_BINDING, resultMapping, settings: { resultMasking: ownMasks as unknown as JsonValue } } as never);
  made.system.instead = () => reply(200, answer);
  const outcome = await made.request();
  assert.equal(outcome.status, 'executed', JSON.stringify(outcome));
  assert.equal(everythingKept(made, [outcome]).includes(CARD), false, 'the card is nowhere in what was returned or kept');
  return (outcome as Extract<ActionOutcome, { status: 'executed' }>).result;
}
const copy = (to: string, from: string = to): JsonObject => ({ to, from });

test('a rule that drops an item of a list does not move what the mapping reads: the mapping sees the answer as it was received', async () => {
  const answer = { lines: ['internal', 'public-ref', CARD], status: 'x' };
  const mapping = [copy('/account', '/lines/2'), copy('/reference', '/lines/1')];
  const rules = [drop('/lines/0'), redact('/account')];
  // Wherever the two rules are written, the card is in the place that is redacted and the reference is the reference.
  for (const [onAction, onBinding] of [[rules, []], [[], rules], [[rules[0]], [rules[1]]], [[rules[1]], [rules[0]]]] as const) {
    assert.deepEqual(await through(answer, onAction as MaskRule[], mapping, onBinding as MaskRule[]), { account: REDACTED, reference: 'public-ref' });
  }
  assert.deepEqual(await through({ c: ['SECRET', 'B', 'C'] }, [drop('/c/0')], [copy('/second', '/c/1'), copy('/third', '/c/2'), copy('/first', '/c/0')]), { second: 'B', third: 'C' });
});

test('a value is masked once, however often its rule applies on the way', async () => {
  // A list that is copied whole loses the items its rules name, once.
  assert.deepEqual(await through({ c: ['SECRET', 'B', 'C'] }, [drop('/c/0')], [copy('/c')]), { c: ['B', 'C'] });
  assert.deepEqual(await through({ c: ['S1', 'S2', 'P1', 'P2'] }, [drop('/c/0'), drop('/c/1')], [copy('/c')]), { c: ['P1', 'P2'] });
  assert.deepEqual(await through({ c: ['S1', 'S2', 'PUB'] }, [drop('/c/0'), redact('/c/1')], [copy('/c')]), { c: [REDACTED, 'PUB'] });
  assert.deepEqual(await through({ c: ['S1', 'B', 'C'] }, [drop('/c/0')], [copy('/c'), copy('/d', '/c')]), { c: ['B', 'C'], d: ['B', 'C'] }, 'hidden where it came from, it is hidden wherever it is carried');

  // The end that is kept, and a digest, are of the value, not of what a first masking left of it.
  const id = '1234567890123456';
  const digest = masked([{ path: '/id', strategy: 'hash' }], { id });
  for (const keepLast of [4, 6, 8]) {
    const rule: MaskRule = { path: '/id', strategy: 'partial', keepLast };
    assert.deepEqual(await through({ id }, [rule], [copy('/id')]), masked([rule], { id }), `the last ${keepLast}, mapped or not`);
  }
  assert.deepEqual(await through({ id }, [{ path: '/id', strategy: 'hash' }], [copy('/id')]), digest);
  assert.deepEqual(await through({ nr: id }, [{ path: '/id', strategy: 'hash' }], [copy('/id', '/nr')]), digest, 'the same digest when the system calls the field something else');
  // Named weakly in the answer and strongly where it lands, or the other way round: the stronger rule, on the value itself.
  assert.deepEqual(await through({ id }, [{ path: '/id', strategy: 'partial' }, { path: '/shown', strategy: 'hash' }], [copy('/shown', '/id')]), { shown: (digest as JsonObject)['id'] });
  assert.deepEqual(await through({ id }, [redact('/id'), { path: '/shown', strategy: 'partial' }], [copy('/shown', '/id')]), { shown: REDACTED });
});

test('of two rules that keep an end of one value, the one that shows less decides, wherever and in whatever order they are written', async () => {
  const id = '1234567890123456';
  const keep = (path: string, keepLast: number): MaskRule => ({ path, strategy: 'partial', keepLast });
  assert.deepEqual(masked([keep('/id', 8), keep('/id', 4)], { id }), { id: '****3456' });
  assert.deepEqual(masked([keep('/id', 4), keep('/id', 8)], { id }), { id: '****3456' });
  // One on the action and one on the binding, either way round.
  assert.deepEqual(await through({ id }, [keep('/id', 8)], [], [keep('/id', 4)]), { id: '****3456' });
  assert.deepEqual(await through({ id }, [keep('/id', 4)], [], [keep('/id', 8)]), { id: '****3456' });
  // One where the value comes from and one where the mapping puts it, either way round.
  assert.deepEqual(await through({ id }, [keep('/id', 8)], [copy('/shown', '/id')], [keep('/shown', 4)]), { shown: '****3456' });
  assert.deepEqual(await through({ id }, [keep('/id', 4)], [copy('/shown', '/id')], [keep('/shown', 8)]), { shown: '****3456' });
  // A value too short for one of them to keep an end of is hidden whole: that shows less than any end.
  assert.deepEqual(masked([keep('/id', 4), keep('/id', 8)], { id: '1234567890' }), { id: REDACTED });
  assert.deepEqual(await through({ id: '1234567890' }, [keep('/id', 8)], [copy('/shown', '/id')], [keep('/shown', 4)]), { shown: REDACTED });
});

test('nothing reads into a hidden value, writes into one, or gets it by copying', async () => {
  const answer = { customer: { card: CARD, name: 'Pat' }, status: 'paid' };
  // A pointer into something hidden finds nothing; a text made with a dropped value is not made.
  assert.deepEqual(await through(answer, [redact('/customer')], [copy('/card', '/customer/card'), { to: '/note', template: 'card {{/customer/card}}' }, copy('/status')]), { status: 'paid' });
  assert.deepEqual(await through(answer, [drop('/customer/card')], [{ to: '/note', template: '{{/customer/name}}: {{/customer/card}}' }, { to: '/who', template: 'for {{/customer/name}}' }]), { who: 'for Pat' });
  assert.deepEqual(await through(answer, [{ path: '/customer/card', strategy: 'partial' }], [{ to: '/note', template: '{{/customer/name}}: {{/customer/card}}' }]), { note: 'Pat: ****1111' });

  // The object that stands for a hidden value gives nothing away to anything but the step that writes the result out.
  const tree = mark(cryptoRegistry, compileMasks([redact('/card')]), { card: CARD }) as { card: Hidden };
  assert.ok(tree.card instanceof Hidden);
  for (const text of [JSON.stringify(tree), JSON.stringify(structuredClone(tree)), JSON.stringify(Object.entries(tree.card)), String(tree.card), inspect(tree, { depth: 9, showHidden: true })]) assert.equal(text.includes(CARD), false, text);
  assert.deepEqual(reveal(tree), { card: REDACTED });
});

test('a mapping that appends to a list is held to the rules of every place of that list', async () => {
  const made = bench();
  const binding = { ...LOOKUP_BINDING, settings: { resultMasking: [{ path: '/cards/0', strategy: 'redact' }] }, resultMapping: [{ to: '/cards', value: [] }, copy('/cards/-', '/k/karte'), copy('/note', '/k/karte')] };
  await assert.rejects(made.gateway.bindings.propose(tenantScope(SHOP), binding as never, ADMIN), { code: 'validation_failed' });
});
