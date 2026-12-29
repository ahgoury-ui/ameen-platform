import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, personKey, cryptoRegistry, type DataSubjectSource } from '@ameen/kernel';
import { ERASURES } from '../src/index.js';
import { DAY, STAFF, entry, fixture, rejectsWith, type Fixture } from './helpers.js';

const ASKED = { subjectId: 'cust-7', type: 'erasure', channel: 'web', actor: STAFF } as const;
const GRANT = { subjectId: 'cust-7', purpose: 'support', version: 'v1', locale: 'en', channel: 'web' } as const;

async function withText(f: Fixture): Promise<Fixture> {
  await f.consent.draftVersion(f.shop, { purpose: 'support', version: 'v1', texts: { en: 'Text.' }, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: 'support', version: 'v1', actor: STAFF });
  return f;
}

test('a stamp from before an erasure does not hold after it, none is given while it runs, and other people and tenants notice nothing', async () => {
  const during: string[] = [];
  const looking: DataSubjectSource = {
    name: 'looking', collect: async () => [],
    async erase() {
      for (const [who, scope] of [['cust-7', f.shop], ['cust-8', f.shop], ['cust-7', f.hotel]] as const) during.push(await f.erasures.stamp(scope, who).then(() => 'given', (error: { code: string }) => error.code));
      await rejectsWith(() => f.erasures.holds(f.shop, 'cust-7', before), ErrorCodes.CONFLICT, 'as soon as it runs');
      return 0;
    },
  };
  const f = await fixture({ sources: [looking] });
  const before = await f.erasures.stamp(f.shop, 'cust-7');
  await f.erasures.holds(f.shop, 'cust-7', before);
  const other = await f.erasures.stamp(f.shop, 'cust-8');
  await f.requests.fulfil(f.shop, (await f.requests.open(f.shop, ASKED)).id, { actor: STAFF });
  assert.deepEqual(during, ['conflict', 'given', 'given']);
  await rejectsWith(() => f.erasures.holds(f.shop, 'cust-7', before), ErrorCodes.CONFLICT, 'and after it ended');
  await f.erasures.holds(f.shop, 'cust-8', other);
  await f.erasures.holds(f.shop, 'cust-7', await f.erasures.stamp(f.shop, 'cust-7'));
  const marks = [...f.storage.partition('demo-shop').kv.keys()].filter((key) => key.startsWith(ERASURES));
  assert.deepEqual(marks, [`${ERASURES}\u0000${personKey(cryptoRegistry, f.shop, 'cust-7')}`], 'the mark names nobody');
});

test('an erasure that fails or whose process stops does not keep the person out for good', async () => {
  let down = true;
  const orders: DataSubjectSource = { name: 'orders', collect: async () => [], erase: async () => (down ? Promise.reject(new Error('down')) : 1) };
  const f = await fixture({ sources: [orders] });
  const { id } = await f.requests.open(f.shop, ASKED);
  await assert.rejects(f.requests.fulfil(f.shop, id, { actor: STAFF }));
  const between = await f.erasures.stamp(f.shop, 'cust-7');
  down = false;
  await f.requests.fulfil(f.shop, id, { actor: STAFF });
  await rejectsWith(() => f.erasures.holds(f.shop, 'cust-7', between), ErrorCodes.CONFLICT, 'the second try marks anew');
  // A process that stopped in the middle: its mark says that it runs, and nobody ends it.
  const never = new Promise<never>(() => undefined);
  void (f.erasures as unknown as { during(...args: unknown[]): Promise<unknown> }).during(f.shop, 'cust-9', () => never);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await rejectsWith(() => f.erasures.stamp(f.shop, 'cust-9'), ErrorCodes.CONFLICT);
  f.clock.advance(16 * 60_000);
  await f.erasures.stamp(f.shop, 'cust-9');
});

test('of two erasures of one person at once, the end of the first does not end the mark of the second', async () => {
  const f = await fixture();
  const { during } = f.erasures as unknown as { during<T>(scope: unknown, who: string, work: () => Promise<T>): Promise<T> };
  let endFirst = (): void => undefined;
  const first = during(f.shop, 'cust-7', () => new Promise<void>((resolve) => (endFirst = resolve)));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await during(f.shop, 'cust-7', async () => {
    endFirst();
    await first;
    await rejectsWith(() => f.erasures.stamp(f.shop, 'cust-7'), ErrorCodes.CONFLICT, 'the second still runs');
  });
  await f.erasures.stamp(f.shop, 'cust-7');
});

test('a consent that is given at the moment of an erasure does not outlive it', async () => {
  const f = await withText(await fixture());
  const { id } = await f.requests.open(f.shop, ASKED);
  // The erasure runs whole between the moment the consent was taken in and the moment it is stored.
  let started = false;
  f.storage.intercept = async (call) => {
    if (call !== 'documents.put' || started) return;
    started = true;
    f.storage.intercept = undefined;
    await f.requests.fulfil(f.shop, id, { actor: STAFF });
  };
  await rejectsWith(() => f.consent.grant(f.shop, GRANT), ErrorCodes.CONFLICT);
  assert.equal(started, true);
  assert.deepEqual(await f.consent.recordsOf(f.shop, 'cust-7'), []);
  await f.consent.grant(f.shop, GRANT);
  assert.equal((await f.consent.recordsOf(f.shop, 'cust-7')).length, 1, 'whoever comes back later is a customer like any other');
});

test('an access request finds the entries of the ledger about the turns of a person', async () => {
  const f = await fixture({ turnsOf: async (_scope, subjectId) => (subjectId === 'cust-7' ? ['turn_a'] : []) });
  const about = (requestId: string) => ({ ...entry(1), type: 'runtime.turn.completed', actor: { kind: 'system' as const, id: 'agent-runtime' }, subject: `turn:${requestId}`, data: { requestId } });
  await f.ledger.append(f.shop, about('turn_a'));
  await f.ledger.append(f.shop, about('turn_b'));
  const { data } = await f.requests.fulfil(f.shop, (await f.requests.open(f.shop, { ...ASKED, type: 'access' })).id, { actor: STAFF });
  assert.deepEqual((data?.['ledger'] as { body: { subject: string } }[]).map(({ body }) => body.subject), ['turn:turn_a']);
  f.clock.advance(DAY);
});
