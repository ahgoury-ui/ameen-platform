import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, canonicalJson, cryptoRegistry } from '@ameen/kernel';
import { subjectDigest, type LedgerRecord } from '../src/index.js';
import { DAY, SHOP, STAFF, START, fixture, rejectsWith, type Fixture } from './helpers.js';

const TEXTS = { en: 'We use your order history to answer you.', ar: 'نستخدم سجل طلباتك للرد عليك.' };
const ASK = { subjectId: 'cust-7', purpose: 'support-history' };

async function withActiveVersion(version = 'v1'): Promise<Fixture> {
  const f = await fixture();
  await f.consent.draftVersion(f.shop, { purpose: ASK.purpose, version, texts: TEXTS, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version, actor: STAFF });
  return f;
}

const entries = async (f: Fixture): Promise<LedgerRecord['body'][]> => (await f.ledger.read(f.shop)).records.map((record) => record.body);

test('consent is given to a version, and is in force only while that version is', async () => {
  const f = await withActiveVersion();
  assert.deepEqual(await f.consent.check(f.shop, ASK), { granted: false, reason: 'never_given' });
  const given = await f.consent.grant(f.shop, { ...ASK, version: 'v1', locale: 'ar', channel: 'web' });
  assert.deepEqual(given, { ...ASK, version: 'v1', locale: 'ar', channel: 'web', grantedAt: new Date(START).toISOString(), withdrawn: false });
  assert.deepEqual(await f.consent.check(f.shop, ASK), { granted: true, version: 'v1', grantedAt: new Date(START).toISOString() });
  assert.deepEqual(await f.consent.check(f.hotel, ASK), { granted: false, reason: 'never_given' }, 'consent given to one tenant says nothing to another');
  assert.deepEqual(await f.consent.check(f.shop, { ...ASK, purpose: 'marketing' }), { granted: false, reason: 'never_given' });

  await f.consent.draftVersion(f.shop, { purpose: ASK.purpose, version: 'v2', texts: { en: 'New text.' }, actor: STAFF });
  assert.equal((await f.consent.check(f.shop, ASK)).granted, true, 'a draft changes nothing');
  await f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version: 'v2', actor: STAFF });
  assert.deepEqual(await f.consent.check(f.shop, ASK), { granted: false, reason: 'outdated_version' });
  assert.equal((await f.consent.getVersion(f.shop, ASK.purpose, 'v1'))?.status, 'retired');
  assert.equal((await f.consent.activeVersion(f.shop, ASK.purpose))?.version, 'v2');
  await rejectsWith(() => f.consent.grant(f.shop, { ...ASK, version: 'v1', locale: 'en', channel: 'web' }), ErrorCodes.CONFLICT, 'the old text');
  await rejectsWith(() => f.consent.grant(f.shop, { ...ASK, version: 'v2', locale: 'ar', channel: 'web' }), ErrorCodes.VALIDATION_FAILED, 'a locale the text does not exist in');
  await f.consent.grant(f.shop, { ...ASK, version: 'v2', locale: 'en', channel: 'web' });
  assert.equal((await f.consent.check(f.shop, ASK)).granted, true);

  assert.equal(await f.consent.withdraw(f.shop, ASK), true);
  assert.equal(await f.consent.withdraw(f.shop, ASK), false);
  assert.deepEqual(await f.consent.check(f.shop, ASK), { granted: false, reason: 'withdrawn' });
});

test('a version keeps its text for ever, and a retired one does not come back', async () => {
  const f = await withActiveVersion();
  await rejectsWith(() => f.consent.draftVersion(f.shop, { purpose: ASK.purpose, version: 'v1', texts: { en: 'Other words.' }, actor: STAFF }), ErrorCodes.CONFLICT);
  assert.deepEqual((await f.consent.getVersion(f.shop, ASK.purpose, 'v1'))?.textHash, cryptoRegistry.hash('sha-256', canonicalJson(TEXTS)));
  await f.consent.draftVersion(f.shop, { purpose: ASK.purpose, version: 'v2', texts: TEXTS, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version: 'v2', actor: STAFF });
  await rejectsWith(() => f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version: 'v1', actor: STAFF }), ErrorCodes.CONFLICT);
  await rejectsWith(() => f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version: 'v9', actor: STAFF }), ErrorCodes.NOT_FOUND);
  await rejectsWith(() => f.consent.draftVersion(f.shop, { purpose: 'Bad Purpose', version: 'v1', texts: TEXTS, actor: STAFF }), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.consent.draftVersion(f.shop, { purpose: 'p', version: 'v1', texts: { en: '  ' }, actor: STAFF }), ErrorCodes.VALIDATION_FAILED);
});

test('missing consent refuses with the governed message and leaves an audit record; consent in force passes', async () => {
  const f = await withActiveVersion();
  const agent = { kind: 'agent', id: 'orders-agent' } as const;
  const error = await rejectsWith(() => f.consent.require(f.shop, ASK, agent), ErrorCodes.CONSENT_MISSING);
  assert.deepEqual(error.toPublic(), new PlatformError(ErrorCodes.CONSENT_MISSING).toPublic());
  assert.doesNotMatch(JSON.stringify(error), /cust-7|support-history/);
  const refusal = (await entries(f)).at(-1);
  assert.deepEqual(
    { type: refusal?.['type'], actor: refusal?.['actor'], subject: refusal?.['subject'], data: refusal?.['data'] },
    { type: 'consent.refused', actor: agent, subject: 'consent:support-history', data: { person: subjectDigest(cryptoRegistry, SHOP, 'cust-7'), reason: 'never_given' } },
  );
  await f.consent.grant(f.shop, { ...ASK, version: 'v1', locale: 'en', channel: 'web' });
  assert.equal((await f.consent.require(f.shop, ASK, agent)).version, 'v1');

  // If the refusal cannot be recorded, the call still refuses.
  f.storage.failNext = { call: 'events.append', error: new PlatformError(ErrorCodes.UNAVAILABLE) };
  await rejectsWith(() => f.consent.require(f.shop, { ...ASK, subjectId: 'cust-8' }, agent), ErrorCodes.UNAVAILABLE);
});

test('every change of consent is on the ledger before it takes effect, and names the person only by a digest', async () => {
  const f = await withActiveVersion();
  await f.consent.grant(f.shop, { ...ASK, version: 'v1', locale: 'en', channel: 'web' });
  await f.consent.withdraw(f.shop, ASK);
  const all = await entries(f);
  assert.deepEqual(all.map((body) => body['type']), ['consent.version.activated', 'consent.granted', 'consent.withdrawn']);
  assert.doesNotMatch(JSON.stringify(all), /cust-7/);
  const person = subjectDigest(cryptoRegistry, SHOP, 'cust-7');
  assert.deepEqual(person, cryptoRegistry.hash('sha-256', 'ameen.subject-v1\ndemo-shop\ncust-7'));
  assert.deepEqual(all[1]?.['data'], { person, version: 'v1', textHash: cryptoRegistry.hash('sha-256', canonicalJson(TEXTS)), locale: 'en', channel: 'web' });

  // When the ledger cannot be written, consent is not recorded as given.
  f.storage.failNext = { call: 'events.append', error: new PlatformError(ErrorCodes.UNAVAILABLE) };
  await rejectsWith(() => f.consent.grant(f.shop, { ...ASK, subjectId: 'cust-9', version: 'v1', locale: 'en', channel: 'web' }), ErrorCodes.UNAVAILABLE);
  assert.deepEqual(await f.consent.check(f.shop, { ...ASK, subjectId: 'cust-9' }), { granted: false, reason: 'never_given' });
});

test("a person's consent records can be listed and erased, and withdrawn ones leave with the retention schedule", async () => {
  const f = await withActiveVersion();
  await f.consent.draftVersion(f.shop, { purpose: 'marketing', version: 'v1', texts: TEXTS, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: 'marketing', version: 'v1', actor: STAFF });
  for (const subjectId of ['cust-7', 'cust-8']) {
    await f.consent.grant(f.shop, { subjectId, purpose: ASK.purpose, version: 'v1', locale: 'en', channel: 'web' });
    await f.consent.grant(f.shop, { subjectId, purpose: 'marketing', version: 'v1', locale: 'en', channel: 'web' });
  }
  assert.deepEqual((await f.consent.recordsOf(f.shop, 'cust-7')).map((given) => given.purpose).sort(), ['marketing', 'support-history']);
  await f.consent.withdraw(f.shop, { subjectId: 'cust-8', purpose: 'marketing' });
  f.clock.advance(3 * DAY);
  assert.equal(await f.consent.purgeWithdrawn(f.shop, new Date(START + DAY).toISOString()), 1);
  assert.deepEqual((await f.consent.recordsOf(f.shop, 'cust-8')).map((given) => given.purpose), ['support-history']);
  assert.equal(await f.consent.eraseSubject(f.shop, 'cust-7'), 2);
  assert.deepEqual(await f.consent.recordsOf(f.shop, 'cust-7'), []);
  assert.deepEqual(await f.consent.check(f.shop, ASK), { granted: false, reason: 'never_given' });
  assert.equal((await f.consent.check(f.shop, { ...ASK, subjectId: 'cust-8' })).granted, true);
});

test('of two activations at once one wins, and an activation that stopped half way is completed by repeating it', async () => {
  const f = await withActiveVersion();
  for (const version of ['v2', 'v3']) await f.consent.draftVersion(f.shop, { purpose: ASK.purpose, version, texts: TEXTS, actor: STAFF });
  const results = await Promise.allSettled(['v2', 'v3'].map((version) => f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version, actor: STAFF })));
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  const winner = (results.find((result) => result.status === 'fulfilled') as PromiseFulfilledResult<{ version: string }>).value.version;
  const loser = winner === 'v2' ? 'v3' : 'v2';
  assert.equal((await f.consent.activeVersion(f.shop, ASK.purpose))?.version, winner);
  assert.equal((await f.consent.getVersion(f.shop, ASK.purpose, loser))?.status, 'draft', 'the loser is not marked as in force');

  // The pointer is set, then writing the version document fails.
  f.storage.failNext = { call: 'documents.put', error: new PlatformError(ErrorCodes.UNAVAILABLE) };
  await rejectsWith(() => f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version: loser, actor: STAFF }), ErrorCodes.UNAVAILABLE);
  const again = await f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version: loser, actor: STAFF });
  assert.equal(again.status, 'active');
  assert.equal((await f.consent.getVersion(f.shop, ASK.purpose, winner))?.status, 'retired');
  assert.equal((await f.consent.getVersion(f.shop, ASK.purpose, 'v1'))?.status, 'retired');
  assert.deepEqual([(await f.consent.activeVersion(f.shop, ASK.purpose))?.status, (await f.consent.activeVersion(f.shop, ASK.purpose))?.version], ['active', loser]);
});
