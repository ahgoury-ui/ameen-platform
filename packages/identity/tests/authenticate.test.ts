import { SecretValue, type Principal, type TenantId } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TokenExchangePort, TokenExchangeRequest } from '../src/index.js';
import { ADMIN, OPERATOR, AUDIENCE, BANK, HOTEL, HOUR, ISSUER, START, fixture, rejectsWith, secret, testIssuer, type Fixture } from './fakes.js';

const customers = testIssuer('cust-1');
const staff = testIssuer('staff-1');
const operators = testIssuer('op-1');
const STAFF_ISSUER = 'https://staff.demo-bank.example';
const PLATFORM_ISSUER = 'https://id.platform.example';
const platformIssuers = [{ issuer: PLATFORM_ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [operators.jwk] }, subjectKind: 'staff', tenantClaim: 'tid', roleClaim: 'roles', roleMap: { ops: 'platform:operator', admin: 'tenant_admin', owner: 'platform:owner' } }];
const bearer = (token: string) => ({ kind: 'bearer' as const, token: secret(token) });

async function setup(options: Parameters<typeof fixture>[0] = {}): Promise<Fixture> {
  const f = fixture({ platformIssuers, ...options });
  await f.issuers.put(f.bank, { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [customers.jwk] }, subjectKind: 'customer', stepUpAcr: ['mfa'], roleClaim: 'roles', roleMap: { vip: 'tenant_admin' } }, OPERATOR);
  await f.issuers.put(f.bank, { issuer: STAFF_ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [staff.jwk] }, subjectKind: 'staff', roleClaim: 'groups', roleMap: { 'risk-team': 'risk', engineers: 'engineer' } }, OPERATOR);
  f.ledger.entries.length = 0;
  return f;
}

const staffToken = (claims: object = {}) => staff.mint({ iss: STAFF_ISSUER, sub: 'staff-alice', ...claims });

describe('who a token signs in', () => {
  it('a customer: no roles, the token kept for exchange, expiry from the token', async () => {
    const f = await setup();
    const token = customers.mint({ roles: ['vip'] });
    const who = await f.authenticate(f.bank, bearer(token));
    assert.deepEqual([who.kind, who.id, who.tenantId, who.authLevel, who.roles, who.scopes], ['customer', 'cust-7', BANK, 'authenticated', [], []]);
    assert.equal(who.expiresAt, new Date(START + 600_000).toISOString());
    assert.equal(who.subjectToken?.reveal(), token);
    assert.ok(!JSON.stringify(who).includes(token), 'a principal that is stored or logged carries no token');
    assert.equal((await f.authenticate(f.bank, bearer(customers.mint({ acr: 'mfa' })))).authLevel, 'step_up');
    assert.equal((await f.authenticate(f.bank, bearer(customers.mint({ acr: 'password' })))).authLevel, 'authenticated');
  });

  it('staff: only roles the issuer configuration maps, plus the roles assigned in the tenant', async () => {
    const f = await setup();
    const who = await f.authenticate(f.bank, bearer(staffToken({ groups: ['risk-team', 'tenant_admin', 'platform:owner', 'nonsense'] })));
    assert.deepEqual([who.kind, who.id, who.roles], ['staff', 'staff-alice', ['risk']]);
    assert.equal(who.subjectToken, undefined);
    await f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-alice' }, roles: ['auditor'], by: ADMIN });
    assert.deepEqual((await f.authenticate(f.bank, bearer(staffToken({ groups: 'engineers risk-team' })))).roles, ['engineer', 'risk', 'auditor']);
    assert.deepEqual((await f.authenticate(f.bank, bearer(staffToken()))).roles, ['auditor']);
  });

  it('labels of documents: only what the issuer configuration maps, for a customer too, and never what the token says of itself', async () => {
    const f = await setup();
    const claims = { tier: ['gold', 'members', 'staff-only'], accessLabels: ['members'], labels: ['members'], scope: 'members' };
    assert.ok(!('accessLabels' in (await f.authenticate(f.bank, bearer(customers.mint(claims))))), 'nothing is configured');
    await f.issuers.put(f.bank, { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [customers.jwk] }, subjectKind: 'customer', labelClaim: 'tier', labelMap: { gold: 'members', silver: 'other' } }, OPERATOR);
    assert.deepEqual((await f.authenticate(f.bank, bearer(customers.mint(claims)))).accessLabels, ['members']);
    assert.ok(!('accessLabels' in (await f.authenticate(f.bank, bearer(customers.mint({ accessLabels: ['members'], tier: 7 }))))));
    await f.access.set(f.bank, { anonymousCustomers: true }, ADMIN);
    assert.ok(!('accessLabels' in (await f.authenticate(f.bank, { kind: 'none' }))));
  });

  it('a disabled subject no longer signs in', async () => {
    const f = await setup();
    await f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-alice' }, roles: [], status: 'disabled', by: ADMIN });
    await rejectsWith(f.authenticate(f.bank, bearer(staffToken({ groups: ['risk-team'] }))), 'forbidden', 'subject_disabled');
  });

  it('a caller that limits failures asks for no record, and gets the same refusal', async () => {
    const f = await setup();
    const forged = () => bearer(`${customers.mint().slice(0, -8)}AAAAAAAA`);
    await rejectsWith(f.authenticate(f.bank, forged(), { unrecorded: true }), 'unauthenticated');
    assert.equal(f.ledger.entries.length, 0);
    await rejectsWith(f.authenticate(f.bank, forged()), 'unauthenticated');
    assert.equal(f.ledger.entries.length, 1);
  });

  it('platform staff: marked as such, with platform roles no tenant issuer can give', async () => {
    const f = await setup();
    const who = await f.authenticate(f.hotel, bearer(operators.mint({ iss: PLATFORM_ISSUER, sub: 'op-omar', tid: HOTEL, roles: ['ops', 'admin'] })));
    assert.deepEqual([who.kind, who.id, who.tenantId, who.roles], ['staff', 'platform:op-omar', HOTEL, ['platform:operator', 'tenant_admin']]);
    await rejectsWith(f.authenticate(f.bank, bearer(staffToken({ sub: 'platform:op-omar' }))), 'unauthenticated', 'subject_reserved');
    await rejectsWith(f.authenticate(f.bank, bearer(staffToken({ sub: 'api-key:AAAA' }))), 'unauthenticated', 'subject_reserved');
    await rejectsWith(f.authenticate(f.bank, bearer(customers.mint({ sub: 'line:whatsapp:aaaa' }))), 'unauthenticated', 'subject_reserved');
  });

  it('a platform token is for the one tenant it names: refused in any other, and refused everywhere when it names none', async () => {
    const f = await setup();
    const owner = { iss: PLATFORM_ISSUER, sub: 'op-omar', roles: ['owner'] };
    const forHotel = bearer(operators.mint({ ...owner, tid: HOTEL }));
    await f.authorize(f.hotel, await f.authenticate(f.hotel, forHotel), 'policy.approve');
    await rejectsWith(f.authenticate(f.bank, forHotel), 'unauthenticated', 'tenant_claim_mismatch');
    assert.equal(f.ledger.last('identity.authentication.refused').tenantId, BANK);
    for (const scope of [f.bank, f.hotel]) await rejectsWith(f.authenticate(scope, bearer(operators.mint(owner))), 'unauthenticated', 'tenant_not_named');
    await rejectsWith(f.authenticate(f.hotel, bearer(operators.mint({ ...owner, tid: 'Not A Tenant' }))), 'unauthenticated', 'tenant_claim_invalid');
    // An issuer of the platform that is configured to name no tenant signs nobody in to any.
    const bare = fixture({ platformIssuers: [{ ...platformIssuers[0], tenantClaim: undefined }] });
    await rejectsWith(bare.authenticate(bare.hotel, forHotel), 'unauthenticated', 'tenant_not_named');
  });

  it('a customer token cannot take the id of the customer who is nobody', async () => {
    const f = await setup();
    await rejectsWith(f.authenticate(f.bank, bearer(customers.mint({ sub: 'anonymous' }))), 'unauthenticated', 'subject_reserved');
    await f.access.set(f.bank, { anonymousCustomers: true }, ADMIN);
    assert.equal((await f.authenticate(f.bank, { kind: 'none' })).id, 'anonymous');
    await rejectsWith(f.authenticate(f.bank, bearer(customers.mint({ sub: 'anonymous' }))), 'unauthenticated', 'subject_reserved');
  });

  it('a token of one tenant\'s issuer is nothing in another tenant', async () => {
    const f = await setup();
    await rejectsWith(f.authenticate(f.hotel, bearer(customers.mint())), 'unauthenticated', 'issuer_unknown');
    assert.equal(f.ledger.last('identity.authentication.refused').tenantId, HOTEL);
  });

  it('refuses every bad token and records why', async () => {
    const f = await setup();
    await rejectsWith(f.authenticate(f.bank, bearer(customers.mint({ exp: 1 }))), 'unauthenticated', 'token_expired');
    await rejectsWith(f.authenticate(f.bank, bearer(staff.mint())), 'unauthenticated', 'key_unknown');
    await rejectsWith(f.authenticate(f.bank, bearer('x.y.z')), 'unauthenticated', 'token_malformed');
    await rejectsWith(f.authenticate(f.bank, { kind: 'bearer', token: 'plain text' } as never), 'unauthenticated', 'credential_unreadable');
    await rejectsWith(f.authenticate(f.bank, { kind: 'magic' } as never), 'unauthenticated', 'credential_unreadable');
    assert.deepEqual(f.ledger.entries.map((entry) => entry.data?.['reason']), ['token_expired', 'key_unknown', 'token_malformed', 'credential_unreadable', 'credential_unreadable']);
  });

  it('no credential is refused, unless the tenant serves anonymous customers', async () => {
    const f = await setup();
    await rejectsWith(f.authenticate(f.bank, { kind: 'none' }), 'unauthenticated', 'no_credential');
    await rejectsWith(f.access.set(f.bank, { anonymousCustomers: 'yes' } as never, ADMIN), 'validation_failed');
    await f.access.set(f.bank, { anonymousCustomers: true }, ADMIN);
    const who = await f.authenticate(f.bank, { kind: 'none' });
    assert.deepEqual([who.kind, who.id, who.authLevel, who.roles, who.scopes], ['customer', 'anonymous', 'anonymous', [], []]);
    await rejectsWith(f.authenticate(f.hotel, { kind: 'none' }), 'unauthenticated', 'no_credential');
    assert.deepEqual(await f.access.get(f.hotel), { anonymousCustomers: false });
  });
});

describe('customer token exchange', () => {
  const calls: TokenExchangeRequest[] = [];
  const answer = { token: 'downstream-token', audience: 'core-api', lifetimeMs: 300_000, fail: false };
  const exchanger: TokenExchangePort = {
    async exchange(_scope, request) {
      calls.push(request);
      if (answer.fail) throw new Error('token service down');
      return { token: new SecretValue(answer.token), audience: answer.audience, expiresAt: new Date(START + answer.lifetimeMs).toISOString() };
    },
  };

  async function ready(): Promise<{ f: Fixture; customer: Principal }> {
    const f = await setup({ exchangers: { main: exchanger } });
    await f.exchanges.configure(f.bank, { audience: 'core-api', exchanger: 'main', settings: { resource: 'accounts' }, by: ADMIN });
    calls.length = 0;
    Object.assign(answer, { token: 'downstream-token', audience: 'core-api', lifetimeMs: 300_000, fail: false });
    return { f, customer: await f.authenticate(f.bank, bearer(customers.mint())) };
  }

  it('exchanges the customer\'s own token for a short-lived credential for one audience', async () => {
    const { f, customer } = await ready();
    const credential = await f.exchangeCustomerToken(f.bank, customer, 'core-api');
    assert.deepEqual([credential.token.reveal(), credential.audience, credential.expiresAt], ['downstream-token', 'core-api', new Date(START + 300_000).toISOString()]);
    assert.equal(calls[0]?.subjectToken.reveal(), customer.subjectToken?.reveal());
    assert.deepEqual([calls[0]?.subject, calls[0]?.audience, calls[0]?.settings], [{ kind: 'customer', id: 'cust-7' }, 'core-api', { resource: 'accounts' }]);
  });

  it('with nothing configured there is no credential: credential_missing, recorded', async () => {
    const f = await setup();
    const customer = await f.authenticate(f.bank, bearer(customers.mint()));
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'not_configured');
    await f.exchanges.configure(f.bank, { audience: 'core-api', exchanger: 'main', by: ADMIN });
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'exchanger_not_registered');
    assert.equal(f.ledger.types().filter((type) => type === 'identity.exchange.refused').length, 2);
  });

  it('refuses a principal that is not the customer, carries no token, has expired or is of another tenant', async () => {
    const { f, customer } = await ready();
    const stored = JSON.parse(JSON.stringify(customer)) as Principal;
    const cases: [string, Principal, string][] = [
      ['a stored principal, whose token is gone', { ...stored, subjectToken: undefined } as unknown as Principal, 'no_subject_token'],
      ['staff', await f.authenticate(f.bank, bearer(staffToken())), 'not_the_customer'],
      ['staff holding a token', { ...customer, kind: 'staff' }, 'not_the_customer'],
      ['the platform\'s own agent', await f.agents.register(f.bank, { id: 'orders', displayName: 'Orders', scopes: ['action:*'], by: ADMIN }).then(() => f.agents.principalOf(f.bank, 'orders')), 'not_the_customer'],
      ['a customer of another tenant', { ...customer, tenantId: HOTEL as TenantId }, 'other_tenant'],
    ];
    for (const [name, who, reason] of cases) await rejectsWith(f.exchangeCustomerToken(f.bank, who, 'core-api'), 'credential_missing', reason, name);
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'another-api'), 'credential_missing', 'not_configured');
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, ''), 'credential_missing', 'audience_invalid');
    f.clock.advance(HOUR);
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'principal_expired');
    assert.equal(calls.length, 0, 'the token left the platform in none of these cases');
  });

  it('does not hand on what the exchange should not have returned', async () => {
    const { f, customer } = await ready();
    answer.audience = 'another-api';
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'exchange_answer_invalid');
    Object.assign(answer, { audience: 'core-api', lifetimeMs: 2 * HOUR });
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'exchange_answer_lifetime');
    answer.lifetimeMs = 0;
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'exchange_answer_lifetime');
    Object.assign(answer, { lifetimeMs: 300_000, fail: true });
    const error = await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'exchange_failed');
    assert.ok(!JSON.stringify(f.ledger.entries).includes('downstream-token') && !String(error.message).includes('downstream'));
  });

  it('a removed exchange gives no credential', async () => {
    const { f, customer } = await ready();
    assert.equal(await f.exchanges.remove(f.bank, 'core-api', ADMIN), true);
    await rejectsWith(f.exchangeCustomerToken(f.bank, customer, 'core-api'), 'credential_missing', 'not_configured');
    await rejectsWith(f.exchangeCustomerToken(f.hotel, { ...customer, tenantId: HOTEL as TenantId }, 'core-api'), 'credential_missing', 'not_configured');
  });
});
