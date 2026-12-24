import { cryptoRegistry, type CryptoRegistry } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseApiKey } from '../src/index.js';
import { ADMIN, BANK, HOTEL, HOUR, MINUTE, fixture, rejectsWith, secret } from './fakes.js';

const DAY = 24 * HOUR;

/** The registry, counting the work done on a presented key. */
function counting(): { crypto: CryptoRegistry; counts: { hash: number; compare: number; random: number[] } } {
  const counts = { hash: 0, compare: 0, random: [] as number[] };
  const crypto: CryptoRegistry = {
    ...cryptoRegistry,
    hash: (alg, data) => ((counts.hash += 1), cryptoRegistry.hash(alg, data)),
    constantTimeEqual: (a, b) => ((counts.compare += 1), cryptoRegistry.constantTimeEqual(a, b)),
    randomBytes: (length) => (counts.random.push(length), cryptoRegistry.randomBytes(length)),
  };
  return { crypto, counts };
}

describe('API keys', () => {
  it('a key holds 32 random bytes from the registry, names its tenant, and is shown once', async () => {
    const { crypto, counts } = counting();
    const f = fixture({ crypto });
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', roles: ['service'], scopes: ['action:orders.*'], actor: ADMIN });
    const text = issued.key.reveal();
    const parsed = parseApiKey(text);
    assert.ok(parsed);
    assert.equal(parsed.tenantId, BANK);
    assert.equal(Buffer.from(parsed.secret, 'base64url').length, 32);
    assert.ok(counts.random.includes(32), 'the secret is 32 bytes of the registry\'s randomness');
    assert.match(text, /^amk1\.demo-bank\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/);
    assert.equal(JSON.stringify(issued), JSON.stringify({ info: issued.info, key: '[secret]' }), 'the key does not serialise');
    assert.ok(!('hash' in issued.info));
    const other = await f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN });
    assert.notEqual(other.key.reveal(), text);
  });

  it('stores a hash and never the key: nothing stored, listed or recorded contains the secret', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN });
    const { secret: value, id } = parseApiKey(issued.key.reveal()) as NonNullable<ReturnType<typeof parseApiKey>>;
    const everything = f.storage.dump() + JSON.stringify(f.ledger.entries) + JSON.stringify(await f.apiKeys.list(f.bank)) + JSON.stringify(await f.apiKeys.get(f.bank, id));
    assert.ok(!everything.includes(value));
    assert.ok(!everything.includes(issued.key.reveal()));
    assert.match(f.storage.dump(), /"alg":"sha-256"/);
    assert.ok(!JSON.stringify(await f.apiKeys.list(f.bank)).includes('"hash"'));
  });

  it('authenticates with the key and with nothing close to it', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', roles: ['service'], scopes: ['action:orders.read'], actor: ADMIN });
    const text = issued.key.reveal();
    const who = await f.authenticate(f.bank, { kind: 'api_key', key: issued.key });
    assert.deepEqual([who.kind, who.id, who.tenantId, who.roles, who.scopes], ['service', `api-key:${issued.info.id}`, BANK, ['service'], ['action:orders.read']]);
    const flipped = text.slice(0, -1) + (text.endsWith('A') ? 'B' : 'A');
    const otherKey = (await f.apiKeys.issue(f.bank, { name: 'other', actor: ADMIN })).key.reveal();
    const mixed = [...text.split('.').slice(0, 3), otherKey.split('.')[3]].join('.');
    const cases: [string, string][] = [
      [flipped, 'secret_wrong'],
      [mixed, 'secret_wrong'],
      [text.replace(issued.info.id, 'AAAAAAAAAAAAAAAA'), 'key_unknown'],
      [text.toUpperCase(), 'key_malformed'],
      [`${text}.`, 'key_malformed'],
      [` ${text}`, 'key_malformed'],
      [text.replace('amk1', 'amk2'), 'key_malformed'],
      ['', 'key_malformed'],
      ['x'.repeat(5000), 'key_malformed'],
    ];
    for (const [presented, reason] of cases) await rejectsWith(f.authenticate(f.bank, { kind: 'api_key', key: secret(presented) }), 'unauthenticated', reason, presented.slice(0, 30));
    assert.equal(f.ledger.types().filter((type) => type === 'identity.authentication.refused').length, cases.length);
    assert.ok(!JSON.stringify(f.ledger.entries).includes(flipped.split('.')[3] as string), 'a refused key is not written down either');
  });

  it('does the same work for every presented key: one hash, one constant-time comparison, the same reads', async () => {
    const { crypto, counts } = counting();
    const f = fixture({ crypto });
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN });
    const revoked = await f.apiKeys.issue(f.bank, { name: 'old', actor: ADMIN });
    await f.apiKeys.revoke(f.bank, revoked.info.id, ADMIN);
    const text = issued.key.reveal();
    const presented = {
      good: text,
      wrong: `${text.slice(0, -2)}${text.endsWith('AA') ? 'BB' : 'AA'}`,
      unknown: text.replace(issued.info.id, 'AAAAAAAAAAAAAAAA'),
      revoked: revoked.key.reveal(),
      noTenant: text.replace(BANK, 'demo-nobody'),
      malformed: 'not-a-key',
    };
    const work: Record<string, string> = {};
    for (const [name, key] of Object.entries(presented)) {
      Object.assign(counts, { hash: 0, compare: 0 });
      f.storage.calls.length = 0;
      f.platform.calls.length = 0;
      await f.resolveTenant({ credential: { kind: 'api_key', key: secret(key) } }).catch(() => undefined);
      work[name] = JSON.stringify([counts.hash, counts.compare, f.storage.calls.map((call) => call.split(' ')[0]), f.platform.calls.map((call) => call.split(' ')[0])]);
    }
    assert.equal(work['good'], JSON.stringify([1, 1, ['get'], ['tenants.get']]));
    for (const name of ['wrong', 'unknown', 'revoked', 'noTenant']) assert.equal(work[name], work['good'], name);
    assert.equal(work['malformed'], JSON.stringify([1, 1, [], []]), 'even a text that is no key is hashed and compared');
  });

  it('a revoked key stops at once and for good', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN });
    await f.authenticate(f.bank, { kind: 'api_key', key: issued.key });
    const info = await f.apiKeys.revoke(f.bank, issued.info.id, ADMIN);
    assert.equal(info.status, 'revoked');
    await rejectsWith(f.authenticate(f.bank, { kind: 'api_key', key: issued.key }), 'unauthenticated', 'key_revoked');
    await rejectsWith(f.resolveTenant({ credential: { kind: 'api_key', key: issued.key } }), 'unauthenticated', 'key_revoked');
    assert.equal((await f.apiKeys.revoke(f.bank, issued.info.id, ADMIN)).revokedAt, info.revokedAt);
    await rejectsWith(f.apiKeys.revoke(f.bank, 'AAAAAAAAAAAAAAAA', ADMIN), 'not_found');
    await rejectsWith(f.apiKeys.rotate(f.bank, issued.info.id, { actor: ADMIN }), 'conflict');
    assert.deepEqual(f.ledger.types().filter((type) => type.startsWith('identity.api_key')), ['identity.api_key.issued', 'identity.api_key.revoked']);
  });

  it('a key expires when it was issued to', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'trial', expiresInDays: 2, actor: ADMIN });
    f.clock.advance(2 * DAY - 1);
    assert.equal((await f.authenticate(f.bank, { kind: 'api_key', key: issued.key })).expiresAt, issued.info.expiresAt);
    f.clock.advance(1);
    await rejectsWith(f.authenticate(f.bank, { kind: 'api_key', key: issued.key }), 'unauthenticated', 'key_expired');
    for (const days of [0, -1, 1.5, 4000, Number.NaN]) await rejectsWith(f.apiKeys.issue(f.bank, { name: 'x', expiresInDays: days, actor: ADMIN }), 'validation_failed');
  });

  it('rotation gives a new key with the same rights; the old one stops at once or after the overlap', async () => {
    const f = fixture();
    const old = await f.apiKeys.issue(f.bank, { name: 'website', roles: ['service'], scopes: ['action:orders.read'], actor: ADMIN });
    const next = await f.apiKeys.rotate(f.bank, old.info.id, { actor: ADMIN, overlapHours: 24 });
    assert.deepEqual([next.info.name, next.info.roles, next.info.scopes, next.info.replaces], ['website', ['service'], ['action:orders.read'], old.info.id]);
    await f.authenticate(f.bank, { kind: 'api_key', key: old.key });
    await f.authenticate(f.bank, { kind: 'api_key', key: next.key });
    f.clock.advance(DAY);
    await rejectsWith(f.authenticate(f.bank, { kind: 'api_key', key: old.key }), 'unauthenticated', 'key_expired');
    const third = await f.apiKeys.rotate(f.bank, next.info.id, { actor: ADMIN });
    await rejectsWith(f.authenticate(f.bank, { kind: 'api_key', key: next.key }), 'unauthenticated', 'key_revoked');
    assert.ok(await f.authenticate(f.bank, { kind: 'api_key', key: third.key }));
  });

  it('notes when a key was last used, at most every five minutes, and never fails a request over it', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN });
    assert.equal((await f.apiKeys.get(f.bank, issued.info.id))?.lastUsedAt, undefined);
    await f.authenticate(f.bank, { kind: 'api_key', key: issued.key });
    const first = (await f.apiKeys.get(f.bank, issued.info.id))?.lastUsedAt;
    assert.equal(first, new Date(f.clock.now()).toISOString());
    f.clock.advance(4 * MINUTE);
    await f.authenticate(f.bank, { kind: 'api_key', key: issued.key });
    assert.equal((await f.apiKeys.get(f.bank, issued.info.id))?.lastUsedAt, first);
    f.clock.advance(MINUTE);
    await f.authenticate(f.bank, { kind: 'api_key', key: issued.key });
    assert.notEqual((await f.apiKeys.get(f.bank, issued.info.id))?.lastUsedAt, first);
    f.storage.failing = (call) => call.includes('identity.api-key-use');
    assert.ok(await f.authenticate(f.bank, { kind: 'api_key', key: issued.key }));
  });

  it('a key of one tenant is nothing in another', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN });
    await rejectsWith(f.authenticate(f.hotel, { kind: 'api_key', key: issued.key }), 'unauthenticated', 'key_of_other_tenant');
    const renamed = secret(issued.key.reveal().replace(BANK, HOTEL));
    await rejectsWith(f.authenticate(f.hotel, { kind: 'api_key', key: renamed }), 'unauthenticated', 'key_unknown');
    assert.deepEqual((await f.apiKeys.list(f.hotel)).items, []);
    assert.equal(await f.apiKeys.get(f.hotel, issued.info.id), undefined);
    await rejectsWith(f.apiKeys.revoke(f.hotel, issued.info.id, ADMIN), 'not_found');
  });

  it('a hash copied to another tenant or key id does not open anything', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN });
    const stored = await f.storage.kv.get(f.bank, 'identity.api-keys', issued.info.id);
    await f.storage.kv.set(f.hotel, 'identity.api-keys', issued.info.id, stored?.value ?? null);
    const renamed = secret(issued.key.reveal().replace(BANK, HOTEL));
    await rejectsWith(f.authenticate(f.hotel, { kind: 'api_key', key: renamed }), 'unauthenticated', 'secret_wrong');
  });

  it('with a pepper, the stored value is a keyed hash', async () => {
    const old = cryptoRegistry.generateSecretKey('hmac-sha-256', { kid: 'pepper-1' });
    const storage = fixture({ apiKeyPeppers: [old] });
    const issued = await storage.apiKeys.issue(storage.bank, { name: 'website', actor: ADMIN });
    assert.match(storage.storage.dump(), /"kid":"pepper-1"/);
    assert.ok(await storage.authenticate(storage.bank, { kind: 'api_key', key: issued.key }));
  });

  it('is recorded before it exists, and does not exist when it cannot be recorded', async () => {
    const f = fixture();
    f.ledger.failing = () => true;
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN }), 'unavailable');
    assert.equal(f.storage.dump(), '[]');
    f.ledger.failing = undefined;
    f.storage.failing = (call) => call.startsWith('set');
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'website', actor: ADMIN }), 'unavailable');
    assert.deepEqual(f.ledger.types(), ['identity.api_key.issued', 'identity.api_key.issued_failed']);
  });

  it('refuses roles and scopes that do not exist, and platform roles', async () => {
    const f = fixture();
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'x', roles: ['root'], actor: ADMIN }), 'validation_failed');
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'x', roles: ['platform:owner'], actor: ADMIN }), 'validation_failed');
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'x', scopes: ['everything'], actor: ADMIN }), 'validation_failed');
    await rejectsWith(f.apiKeys.issue(f.bank, { name: '', actor: ADMIN }), 'validation_failed');
  });
});
