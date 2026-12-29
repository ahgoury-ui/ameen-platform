/** A person is named in the ledger by a keyed digest where the tenant has keys, and is still found by the name of before. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, cryptoRegistry, tenantIdOf, type MacKey, type TenantKeysPort } from '@ameen/kernel';
import { pseudonymOf, subjectDigest } from '../src/index.js';
import { SHOP, STAFF, fixture, rejectsWith } from './helpers.js';

const TEXTS = { en: 'We use your order history to answer you.' };
const ASK = { subjectId: 'cust-7', purpose: 'support-history' };
const customer = { kind: 'customer', id: 'cust-7' } as const;

/** Keys as a store that seals gives them: one for each tenant, and a digest nobody computes without it. */
function tenantKeys(): TenantKeysPort & { away: boolean } {
  const kept = new Map<string, MacKey>();
  const keys = {
    away: false,
    async digest(scope: Parameters<TenantKeysPort['digest']>[0], purpose: string, text: string): Promise<string> {
      if (keys.away) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the key service does not answer');
      const name = `${tenantIdOf(scope)}\n${purpose}`;
      const key = kept.get(name) ?? cryptoRegistry.generateSecretKey('hmac-sha-256');
      kept.set(name, key);
      const tag = cryptoRegistry.mac(key, text);
      return `${tag.alg}:${tag.value}`;
    },
    rotate: async () => undefined,
  };
  return keys;
}

test('with the keys of the tenant, nothing in the ledger can be computed from a customer number, and the person is found all the same', async () => {
  const keys = tenantKeys();
  const before = await fixture();
  await before.consent.draftVersion(before.shop, { purpose: ASK.purpose, version: 'v1', texts: TEXTS, actor: STAFF });
  await before.consent.activateVersion(before.shop, { purpose: ASK.purpose, version: 'v1', actor: STAFF });
  // An entry from before persons were named under a key.
  await before.consent.require(before.shop, ASK, customer).catch(() => undefined);
  const f = await fixture({ storage: before.storage, clock: before.clock, signer: before.signer, keys });
  await f.consent.grant(f.shop, { ...ASK, version: 'v1', locale: 'en', channel: 'web', actor: customer });
  await f.consent.withdraw(f.shop, { ...ASK, actor: { kind: 'agent', id: 'support-agent', onBehalfOf: customer } });
  const request = await f.requests.open(f.shop, { subjectId: 'cust-7', type: 'access', channel: 'web', actor: customer });

  const bodies = (await f.ledger.read(f.shop)).records.map((record) => record.body);
  const [plain, pseudonym] = [subjectDigest(cryptoRegistry, SHOP, 'cust-7'), pseudonymOf(cryptoRegistry, SHOP, 'cust-7')];
  const since = JSON.stringify(bodies.slice(2));
  assert.equal(JSON.stringify(bodies[1]).includes(plain.value), true, 'the entry of before is as it was');
  for (const guessable of ['cust-7', plain.value, pseudonym]) assert.equal(since.includes(guessable), false, guessable);
  const named = await f.persons.digest(f.shop, 'cust-7');
  assert.equal(named.alg, 'hmac-sha-256');
  assert.deepEqual(bodies[2]?.['data'], { ...(bodies[2]?.['data'] as object), person: named });
  assert.deepEqual(bodies[2]?.['actor'], { kind: 'customer', id: `subject:hmac-sha-256:${named.value}` });
  assert.deepEqual(bodies[3]?.['actor'], { kind: 'agent', id: 'support-agent', onBehalfOf: { kind: 'customer', id: `subject:hmac-sha-256:${named.value}` } });
  // The same person in another tenant, and another person here, have other names.
  assert.notEqual((await f.persons.digest(f.hotel, 'cust-7')).value, named.value);
  assert.notEqual((await f.persons.digest(f.shop, 'cust-8')).value, named.value);
  assert.deepEqual(await f.persons.digest(f.shop, 'cust-7'), named);

  // Access finds what was written under either name: the entry of before, and those since.
  const { data } = await f.requests.fulfil(f.shop, request.id, { actor: STAFF });
  assert.deepEqual((data?.['ledger'] as { body: { type: string } }[]).map((item) => item.body.type), ['consent.refused', 'consent.granted', 'consent.withdrawn', 'dsr.opened']);
});

test('without the key no entry about a person is written under a name that can be guessed', async () => {
  const keys = tenantKeys();
  const f = await fixture({ keys });
  await f.consent.draftVersion(f.shop, { purpose: ASK.purpose, version: 'v1', texts: TEXTS, actor: STAFF });
  await f.consent.activateVersion(f.shop, { purpose: ASK.purpose, version: 'v1', actor: STAFF });
  keys.away = true;
  const records = async (): Promise<number> => (await f.ledger.read(f.shop)).records.length;
  const had = await records();
  await rejectsWith(() => f.consent.grant(f.shop, { ...ASK, version: 'v1', locale: 'en', channel: 'web', actor: customer }), ErrorCodes.UNAVAILABLE);
  await rejectsWith(() => f.requests.open(f.shop, { subjectId: 'cust-7', type: 'access', channel: 'web', actor: customer }), ErrorCodes.UNAVAILABLE);
  assert.equal(await records(), had);
  assert.equal((await f.consent.check(f.shop, ASK)).granted, false);
});
