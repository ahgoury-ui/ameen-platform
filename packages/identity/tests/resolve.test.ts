/** Tenant resolution: API key, token claim, host; no fall-through on an invalid credential. */
import { tenantScope, withTenant } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADMIN, OPERATOR, adminOf, operatorOf, AUDIENCE, BANK, HOTEL, ISSUER, SHOP, fixture, rejectsWith, secret, tenant, testIssuer, type Fixture } from './fakes.js';
import { TOKENS } from './fixtures/tokens.js';

const ed = testIssuer();
const PLATFORM_ISSUER = 'https://id.platform.example';
const platformEd = testIssuer('op-1');
const platformIssuers = [{ issuer: PLATFORM_ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [platformEd.jwk] }, subjectKind: 'staff', tenantClaim: 'tenant', roleClaim: 'roles', roleMap: { ops: 'platform:operator' } }];
const bearer = (token: string) => ({ kind: 'bearer' as const, token: secret(token) });

async function setup(): Promise<Fixture & { key: ReturnType<typeof secret> }> {
  const f = fixture({ platformIssuers });
  await f.issuers.put(f.bank, { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA', 'RS256'], jwks: { keys: [ed.jwk, TOKENS.rsJwk] }, subjectKind: 'customer', tenantClaim: 'tid' }, OPERATOR);
  await f.hosts.bind(f.bank, 'chat.demo-bank.example', OPERATOR);
  await f.hosts.bind(f.hotel, 'chat.demo-hotel.example', operatorOf(HOTEL));
  const { key } = await f.apiKeys.issue(f.bank, { name: 'website', by: ADMIN });
  f.ledger.entries.length = 0;
  return { ...f, key };
}

describe('the three ways to a tenant', () => {
  it('an API key leads to the tenant it was issued for', async () => {
    const f = await setup();
    assert.equal(await f.resolveTenant({ credential: { kind: 'api_key', key: f.key } }), BANK);
    assert.equal(await f.resolveTenant({ credential: { kind: 'api_key', key: f.key }, host: 'api.platform.example' }), BANK, 'a host bound to nobody says nothing');
    assert.equal(await f.resolveTenant({ credential: { kind: 'api_key', key: f.key }, host: 'chat.demo-bank.example:443' }), BANK);
  });

  it('a token leads to the tenant of its issuer, or to the tenant a platform issuer names in a claim', async () => {
    const f = await setup();
    assert.equal(await f.resolveTenant({ credential: bearer(ed.mint()) }), BANK);
    assert.equal(await f.resolveTenant({ credential: bearer(ed.mint({ tid: BANK })) }), BANK);
    assert.equal(await f.resolveTenant({ credential: bearer(TOKENS.rs256) }), BANK);
    assert.equal(await f.resolveTenant({ credential: bearer(platformEd.mint({ iss: PLATFORM_ISSUER, tenant: HOTEL })) }), HOTEL);
  });

  it('a host leads to the tenant it is bound to, only when there is no credential', async () => {
    const f = await setup();
    for (const host of ['chat.demo-bank.example', 'CHAT.Demo-Bank.Example', 'chat.demo-bank.example:8443', 'chat.demo-bank.example.']) {
      assert.equal(await f.resolveTenant({ credential: { kind: 'none' }, host }), BANK, host);
    }
    assert.equal(await f.resolveTenant({ credential: { kind: 'none' }, host: 'chat.demo-hotel.example' }), HOTEL);
  });
});

describe('no fall-through', () => {
  it('an invalid credential is refused even at a host that alone would have found a tenant', async () => {
    const f = await setup();
    const host = 'chat.demo-bank.example';
    const text = f.key.reveal();
    const invalid: [string, object, string][] = [
      ['a key with a wrong secret', { kind: 'api_key', key: secret(`${text.slice(0, -1)}${text.endsWith('A') ? 'B' : 'A'}`) }, 'secret_wrong'],
      ['a text that is no key', { kind: 'api_key', key: secret('hello') }, 'key_malformed'],
      ['an empty key', { kind: 'api_key', key: secret('') }, 'key_malformed'],
      ['a key for a tenant that does not exist', { kind: 'api_key', key: secret(text.replace(BANK, 'demo-clinic')) }, 'key_unknown'],
      ['a token that is not a token', bearer('hello'), 'token_malformed'],
      ['an empty token', bearer(''), 'token_malformed'],
      ['a token of an unknown issuer', bearer(ed.mint({ iss: 'https://id.unknown.example' })), 'issuer_unknown'],
      ['a token signed by someone else', bearer(testIssuer().mint()), 'signature_invalid'],
      ['an expired token', bearer(ed.mint({ exp: 1 })), 'token_expired'],
      ['an unsigned token', bearer(`${TOKENS.rs256.split('.').slice(0, 2).join('.')}.`), 'token_unsigned'],
      ['a credential of no known kind', { kind: 'cookie', value: 'x' }, 'credential_unreadable'],
      ['a key that is not a secret value', { kind: 'api_key', key: text }, 'credential_unreadable'],
      ['no credential member at all', undefined as unknown as object, 'credential_unreadable'],
    ];
    for (const [name, credential, reason] of invalid) {
      f.platform.calls.length = 0;
      await rejectsWith(f.resolveTenant({ credential, host } as never), 'unauthenticated', reason, name);
      assert.ok(!f.platform.calls.includes('directory.resolve host'), `${name}: the host was not even looked up`);
    }
    await f.settled();
    assert.equal(f.ledger.entries.filter((entry) => entry.type === 'identity.tenant.refused').length, invalid.length, 'every refusal is recorded');
  });

  it('there is no default tenant: nothing that identifies one is a refusal', async () => {
    const f = await setup();
    await rejectsWith(f.resolveTenant({ credential: { kind: 'none' } }), 'tenant_missing', 'no_credential_no_host');
    await rejectsWith(f.resolveTenant({ credential: { kind: 'none' }, host: 'unknown.example' }), 'tenant_missing', 'host_unknown');
    for (const host of ['', 'chat.demo-bank.example.evil.example', 'chat.demo-bank.example@evil.example', '[::1]', 'a..b', 'chat.demo-bank.example/x', 'chat_demo', 'x'.repeat(300), 7]) {
      await rejectsWith(f.resolveTenant({ credential: { kind: 'none' }, host: host as string }), 'tenant_missing', 'host_unknown', String(host));
    }
    await f.settled();
    assert.ok(f.ledger.entries.every((entry) => entry.tenantId === 'platform' && entry.type === 'identity.tenant.refused'));
  });

  it('a valid credential at the address of another tenant is refused', async () => {
    const f = await setup();
    await rejectsWith(f.resolveTenant({ credential: { kind: 'api_key', key: f.key }, host: 'chat.demo-hotel.example' }), 'tenant_scope_violation', 'host_of_other_tenant');
    await rejectsWith(f.resolveTenant({ credential: bearer(ed.mint()), host: 'chat.demo-hotel.example' }), 'tenant_scope_violation', 'host_of_other_tenant');
    await f.settled();
    assert.equal(f.ledger.last('identity.tenant.refused').tenantId, BANK);
  });

  it('a token cannot choose its tenant: a tenant\'s issuer speaks for that tenant alone', async () => {
    const f = await setup();
    await rejectsWith(f.resolveTenant({ credential: bearer(ed.mint({ tid: HOTEL })) }), 'unauthenticated', 'tenant_claim_mismatch');
    await rejectsWith(f.resolveTenant({ credential: bearer(ed.mint({ tenant: HOTEL, tid: [BANK] })) }), 'unauthenticated', 'tenant_claim_mismatch');
    // The tenant's issuer cannot pass for the platform's: the configuration is found by the issuer's exact name.
    await rejectsWith(f.resolveTenant({ credential: bearer(ed.mint({ iss: PLATFORM_ISSUER, tenant: HOTEL })) }), 'unauthenticated', 'key_unknown');
  });

  it('a platform token must name a tenant that exists', async () => {
    const f = await setup();
    const mint = (claims: object) => bearer(platformEd.mint({ iss: PLATFORM_ISSUER, ...claims }));
    await rejectsWith(f.resolveTenant({ credential: mint({}), host: 'chat.demo-bank.example' }), 'tenant_missing', 'tenant_not_named');
    await rejectsWith(f.resolveTenant({ credential: mint({ tenant: 'Not A Tenant' }) }), 'unauthenticated', 'tenant_claim_invalid');
    await rejectsWith(f.resolveTenant({ credential: mint({ tenant: 'demo-clinic' }) }), 'unauthenticated', 'tenant_unknown');
  });
});

describe('tenants out of service', () => {
  it('refuses a valid key, a valid token and the host of a suspended tenant', async () => {
    const f = fixture({ platformIssuers });
    const shop = tenantScope(SHOP);
    const { key } = await f.apiKeys.issue(shop, { name: 'website', by: adminOf(SHOP) });
    await f.hosts.bind(shop, 'chat.demo-shop.example', operatorOf(SHOP));
    await rejectsWith(f.resolveTenant({ credential: { kind: 'api_key', key } }), 'forbidden', 'tenant_inactive');
    await rejectsWith(f.resolveTenant({ credential: bearer(platformEd.mint({ iss: PLATFORM_ISSUER, tenant: SHOP })) }), 'forbidden', 'tenant_inactive');
    await rejectsWith(f.resolveTenant({ credential: { kind: 'none' }, host: 'chat.demo-shop.example' }), 'tenant_missing', 'tenant_inactive');
    await f.settled();
    assert.equal(f.ledger.entries.filter((entry) => entry.type === 'identity.tenant.refused' && entry.tenantId === SHOP).length, 2);
  });
});

describe('where resolution runs and what it records', () => {
  it('works when called from inside a tenant\'s flow, without widening that flow', async () => {
    const f = await setup();
    assert.equal(await withTenant(tenant(HOTEL), () => f.resolveTenant({ credential: { kind: 'api_key', key: f.key } })), BANK);
  });

  it('records a refusal with the tenant when one is known and with the platform when none is, and never the credential', async () => {
    const f = await setup();
    const token = ed.mint({ exp: 1 });
    await rejectsWith(f.resolveTenant({ credential: bearer(token), host: 'chat.demo-bank.example' }), 'unauthenticated');
    await f.settled();
    const entry = f.ledger.last('identity.tenant.refused');
    assert.equal(entry.tenantId, BANK);
    assert.deepEqual(entry.data, { reason: 'token_expired', code: 'unauthenticated', credential: 'bearer', host: 'chat.demo-bank.example' });
    await rejectsWith(f.resolveTenant({ credential: bearer(ed.mint({ iss: 'https://nobody.example' })) }), 'unauthenticated');
    await f.settled();
    assert.equal(f.ledger.last('identity.tenant.refused').tenantId, 'platform');
    assert.ok(!JSON.stringify(f.ledger.entries).includes(token.split('.')[2] as string));
  });

  it('refuses all the same when the refusal cannot be recorded', async () => {
    const f = await setup();
    f.ledger.failing = () => true;
    await rejectsWith(f.resolveTenant({ credential: bearer('junk') }), 'unauthenticated', 'token_malformed');
  });

  it('refuses when the issuer\'s keys cannot be had, and says so as unavailable', async () => {
    const f = fixture({ keySetFetcher: async () => Promise.reject(new Error('down')) });
    await f.issuers.put(f.bank, { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwksUri: 'https://id.demo-bank.example/keys', subjectKind: 'customer' }, OPERATOR);
    await rejectsWith(f.resolveTenant({ credential: bearer(ed.mint()), host: 'chat.demo-bank.example' }), 'unavailable');
  });
});

describe('host names and issuers belong to one tenant', () => {
  it('a host or an issuer bound to one tenant cannot be taken or released by another', async () => {
    const f = await setup();
    await rejectsWith(f.hosts.bind(f.hotel, 'chat.demo-bank.example', operatorOf(HOTEL)), 'conflict');
    assert.equal(await f.hosts.unbind(f.hotel, 'chat.demo-bank.example', adminOf(HOTEL)), false);
    assert.equal(await f.resolveTenant({ credential: { kind: 'none' }, host: 'chat.demo-bank.example' }), BANK);
    await rejectsWith(f.issuers.put(f.hotel, { issuer: ISSUER, audiences: ['x'], algorithms: ['EdDSA'], jwks: { keys: [testIssuer().jwk] }, subjectKind: 'customer' }, operatorOf(HOTEL)), 'conflict');
    assert.equal(await f.issuers.remove(f.hotel, ISSUER, adminOf(HOTEL)), false);
    assert.equal(await f.resolveTenant({ credential: bearer(ed.mint()) }), BANK);
    assert.deepEqual(await f.hosts.list(f.bank), ['chat.demo-bank.example']);
    assert.deepEqual(await f.hosts.list(f.hotel), ['chat.demo-hotel.example']);
    for (const host of ['', 'a b', '*.demo-bank.example', 'http://x']) await rejectsWith(f.hosts.bind(f.bank, host, OPERATOR), 'validation_failed', undefined, host);
  });

  it('after unbinding or removing, the host and the issuer lead nowhere', async () => {
    const f = await setup();
    assert.equal(await f.hosts.unbind(f.bank, 'Chat.Demo-Bank.example', ADMIN), true);
    await rejectsWith(f.resolveTenant({ credential: { kind: 'none' }, host: 'chat.demo-bank.example' }), 'tenant_missing');
    assert.equal(await f.issuers.remove(f.bank, ISSUER, ADMIN), true);
    await rejectsWith(f.resolveTenant({ credential: bearer(ed.mint()) }), 'unauthenticated', 'issuer_unknown');
    assert.deepEqual(await f.issuers.list(f.bank), []);
  });

  it('a tenant has one issuer per kind of subject, cannot claim the platform\'s issuer, and cannot map to platform roles', async () => {
    const f = await setup();
    const other = { issuer: 'https://id2.demo-bank.example', audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [ed.jwk] } };
    await rejectsWith(f.issuers.put(f.bank, { ...other, subjectKind: 'customer' }, OPERATOR), 'conflict');
    await rejectsWith(f.issuers.put(f.bank, { ...other, issuer: PLATFORM_ISSUER, subjectKind: 'staff' }, OPERATOR), 'conflict');
    await rejectsWith(f.issuers.put(f.bank, { ...other, subjectKind: 'staff', roleClaim: 'roles', roleMap: { ops: 'platform:owner' } }, OPERATOR), 'validation_failed');
    assert.equal((await f.issuers.put(f.bank, { ...other, subjectKind: 'staff', roleClaim: 'roles', roleMap: { ops: 'engineer' } }, OPERATOR)).subjectKind, 'staff');
    assert.equal((await f.issuers.list(f.bank)).length, 2);
    assert.ok(f.ledger.types().includes('identity.issuer.configured'));
  });
});
