/**
 * Who stands behind a credential, and what one may hand out. A key or an agent is never worth more
 * than the person who made it, and that person is carried on every principal the credential signs
 * in, so that whoever compares people (maker and checker, "nobody sets their own roles") sees them.
 */
import type { Principal } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkGrant } from '../src/roles.js';
import { ADMIN, AUDIENCE, BANK, DAY_MS, HOTEL, ISSUER, OPERATOR, START, adminOf, fixture, rejectsWith, secret, staffOf, testIssuer, type Fixture } from './fakes.js';

const ALICE = staffOf(BANK, 'staff-alice', ['tenant_admin']);
const BOB = staffOf(BANK, 'staff-bob', ['tenant_admin']);
const SAM = staffOf(BANK, 'staff-sam', ['security']);
const alice = { kind: 'staff', id: 'staff-alice' } as const;
const signInWith = (f: Fixture, issued: { key: Principal['subjectToken'] }): Promise<Principal> => f.authenticate(f.bank, { kind: 'api_key', key: issued.key as never });

describe('the person behind a credential', () => {
  it('a key carries the person who issued it, and nothing the caller says changes that', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'pipeline', roles: ['risk'], by: ALICE, responsible: { kind: 'staff', id: 'staff-zed' }, createdBy: BOB } as never);
    assert.deepEqual(issued.info.responsible, alice);
    const who = await signInWith(f, issued);
    assert.deepEqual([who.kind, who.id, who.responsible], ['service', `api-key:${issued.info.id}`, alice]);
    assert.deepEqual(f.ledger.last('identity.api_key.issued').data?.['responsible'], alice);
  });

  it('a key issued by a key carries the person behind the first', async () => {
    const f = fixture();
    const first = await signInWith(f, await f.apiKeys.issue(f.bank, { name: 'issuer', roles: ['security'], by: ALICE }));
    const second = await f.apiKeys.issue(f.bank, { name: 'made by a key', roles: ['security'], by: first });
    const third = await f.apiKeys.issue(f.bank, { name: 'and again', roles: [], by: await signInWith(f, await f.apiKeys.issue(f.bank, { name: 'k', roles: ['security'], by: first })) });
    assert.deepEqual((await signInWith(f, second)).responsible, alice);
    assert.deepEqual((await signInWith(f, third)).responsible, alice);
    assert.deepEqual(second.info.createdBy, { kind: 'service', id: first.id, onBehalfOf: alice });
  });

  it('a rotated key carries the person who rotated it: they hold the new key', async () => {
    const f = fixture();
    const old = await f.apiKeys.issue(f.bank, { name: 'pipeline', roles: ['risk'], by: ALICE });
    const same = await f.apiKeys.rotate(f.bank, old.info.id, { by: ALICE, overlapHours: 1 });
    assert.deepEqual((await signInWith(f, same)).responsible, alice);
    assert.deepEqual((await signInWith(f, old)).responsible, alice, 'the old key, while it still works');
    const other = await f.apiKeys.rotate(f.bank, same.info.id, { by: BOB });
    assert.deepEqual((await signInWith(f, other)).responsible, { kind: 'staff', id: 'staff-bob' });
  });

  it('an agent carries the person it acts for', async () => {
    const f = fixture();
    await f.agents.register(f.bank, { id: 'helper', displayName: 'Helper', scopes: ['action:orders.*'], by: ADMIN });
    assert.equal((await f.agents.principalOf(f.bank, 'helper')).responsible, undefined);
    assert.deepEqual((await f.agents.principalOf(f.bank, 'helper', ALICE)).responsible, alice);
    const throughKey = await signInWith(f, await f.apiKeys.issue(f.bank, { name: 'k', by: ALICE }));
    assert.deepEqual((await f.agents.principalOf(f.bank, 'helper', throughKey)).responsible, alice);
    const customer: Principal = { ...ALICE, kind: 'customer', id: 'cust-7', roles: [] };
    assert.deepEqual((await f.agents.principalOf(f.bank, 'helper', customer)).responsible, { kind: 'customer', id: 'cust-7' });
    await rejectsWith(f.agents.principalOf(f.bank, 'helper', adminOf(HOTEL)), 'forbidden', 'other_tenant');
  });

  it('a key stops working when the person behind it is disabled in the tenant', async () => {
    const f = fixture();
    const issued = await f.apiKeys.issue(f.bank, { name: 'pipeline', roles: ['risk'], by: ALICE });
    await f.roles.assign(f.bank, { subject: alice, roles: [], status: 'disabled', by: BOB });
    await rejectsWith(signInWith(f, issued), 'forbidden', 'issuer_disabled');
    await f.roles.assign(f.bank, { subject: alice, roles: [], by: BOB });
    assert.ok(await signInWith(f, issued));
  });
});

describe('nobody hands out more than they hold', () => {
  it('a key cannot hold a permission its issuer lacks, at issue or at rotation', async () => {
    const f = fixture();
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'way up', roles: ['tenant_admin'], by: SAM }), 'forbidden', 'grant_exceeds_own');
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'way up', roles: ['risk'], by: SAM }), 'forbidden', 'grant_exceeds_own');
    assert.deepEqual((await f.apiKeys.list(f.bank)).items, [], 'nothing was issued');
    assert.deepEqual(f.ledger.last('identity.access.denied').data, { reason: 'grant_exceeds_own', roles: ['risk'], scopes: [] });
    assert.deepEqual((await f.apiKeys.issue(f.bank, { name: 'mine', roles: ['security'], by: SAM })).info.roles, ['security'], 'what the issuer holds can be given');
  });

  it('the bound is the issuer\'s permissions, role by role', async () => {
    const f = fixture();
    // An auditor reads policy; security does not. So security cannot make an auditor's key.
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'reader', roles: ['auditor'], by: staffOf(BANK, 'staff-sam', ['security']) }), 'forbidden', 'grant_exceeds_own');
    const risk = await f.apiKeys.issue(f.bank, { name: 'pipeline', roles: ['risk'], by: ALICE });
    await rejectsWith(f.apiKeys.rotate(f.bank, risk.info.id, { by: SAM }), 'forbidden', 'grant_exceeds_own');
    assert.equal((await f.apiKeys.get(f.bank, risk.info.id))?.status, 'active', 'the refused rotation changed nothing');
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'x', by: staffOf(BANK, 'staff-rita', ['risk']) }), 'forbidden', 'permission_missing');
    await rejectsWith(f.apiKeys.revoke(f.bank, risk.info.id, staffOf(BANK, 'staff-rita', ['risk'])), 'forbidden', 'permission_missing');
    await rejectsWith(f.apiKeys.issue(f.hotel, { name: 'x', by: ALICE }), 'forbidden', 'other_tenant');
  });

  it('a key cannot hold a scope its issuer neither holds nor may grant', async () => {
    const f = fixture();
    await rejectsWith(f.apiKeys.issue(f.bank, { name: 'acts', roles: [], scopes: ['action:orders.cancel'], by: SAM }), 'forbidden', 'grant_exceeds_own');
    const holder: Principal = { ...SAM, scopes: ['action:orders.*'] };
    assert.deepEqual((await f.apiKeys.issue(f.bank, { name: 'acts', scopes: ['action:orders.cancel', 'action:orders.*'], by: holder })).info.scopes, ['action:orders.cancel', 'action:orders.*']);
    for (const wider of ['action:*', 'action:payments.send', 'data:orders.read']) await rejectsWith(f.apiKeys.issue(f.bank, { name: 'acts', scopes: [wider], by: holder }), 'forbidden', 'grant_exceeds_own', wider);
    const narrow: Principal = { ...SAM, scopes: ['action:orders.cancel'] };
    assert.throws(() => checkGrant(narrow, [], ['action:orders.*']), { code: 'forbidden' }, 'a single action does not cover the pattern over it');
    assert.doesNotThrow(() => checkGrant({ ...narrow, roles: ['engineer'] }, [], ['action:*']), 'whoever may grant scopes may grant any');
    assert.throws(() => checkGrant({ ...ALICE, kind: 'agent' }, ['auditor'], []), { code: 'forbidden' }, 'an agent holds no permission to give');
  });

  it('the person behind a key cannot use the key to set their own roles', async () => {
    const f = fixture();
    const key = await signInWith(f, await f.apiKeys.issue(f.bank, { name: 'mine', roles: ['security'], by: SAM }));
    await f.authorize(f.bank, key, 'roles.manage');
    await rejectsWith(f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-sam' }, roles: ['tenant_admin'], by: key }), 'forbidden', 'own_roles');
    const chained = await signInWith(f, await f.apiKeys.issue(f.bank, { name: 'second', roles: ['security'], by: key }));
    await rejectsWith(f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-sam' }, roles: ['tenant_admin'], by: chained }), 'forbidden', 'own_roles');
    assert.equal(await f.roles.assignment(f.bank, { kind: 'staff', id: 'staff-sam' }), undefined);
    assert.deepEqual(f.ledger.last('identity.access.denied').actor, { kind: 'service', id: chained.id, onBehalfOf: { kind: 'staff', id: 'staff-sam' } });
    // For someone else it works, and the record names the key and the person behind it.
    await f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-tom' }, roles: ['security'], by: key });
    assert.deepEqual(f.ledger.last('identity.roles.assigned').actor, { kind: 'service', id: key.id, onBehalfOf: { kind: 'staff', id: 'staff-sam' } });
  });

  it('an agent is registered only by someone who may manage actions, and never by an agent', async () => {
    const f = fixture();
    const input = { id: 'orders', displayName: 'Orders', scopes: ['action:orders.*'] };
    await rejectsWith(f.agents.register(f.bank, { ...input, by: SAM }), 'forbidden', 'permission_missing');
    await rejectsWith(f.agents.register(f.bank, { ...input, by: adminOf(HOTEL) }), 'forbidden', 'other_tenant');
    await f.agents.register(f.bank, { ...input, by: staffOf(BANK, 'staff-eve', ['engineer']) });
    const agent = await f.agents.principalOf(f.bank, 'orders', ALICE);
    await rejectsWith(f.agents.register(f.bank, { ...input, scopes: ['action:*'], by: agent }), 'forbidden', 'agents_hold_scopes_only');
    assert.deepEqual((await f.agents.get(f.bank, 'orders'))?.scopes, ['action:orders.*']);
  });

  it('every administrative act needs its permission, in the tenant it is for', async () => {
    const f = fixture();
    const reader = staffOf(BANK, 'staff-ann', ['auditor']);
    const issuer = { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [testIssuer().jwk] }, subjectKind: 'customer' };
    const acts: [string, () => Promise<unknown>][] = [
      ['keys.issue', () => f.apiKeys.issue(f.bank, { name: 'x', by: reader })],
      ['roles.assign', () => f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-tom' }, roles: [], by: reader })],
      ['issuers.put', () => f.issuers.put(f.bank, issuer, reader)],
      ['issuers.remove', () => f.issuers.remove(f.bank, ISSUER, reader)],
      ['hosts.bind', () => f.hosts.bind(f.bank, 'chat.demo-bank.example', reader)],
      ['hosts.unbind', () => f.hosts.unbind(f.bank, 'chat.demo-bank.example', reader)],
      ['access.set', () => f.access.set(f.bank, { anonymousCustomers: true }, reader)],
      ['exchanges.configure', () => f.exchanges.configure(f.bank, { audience: 'core', exchanger: 'main', by: reader })],
      ['exchanges.remove', () => f.exchanges.remove(f.bank, 'core', reader)],
      ['agents.register', () => f.agents.register(f.bank, { id: 'a', displayName: 'A', scopes: [], by: reader })],
    ];
    for (const [name, act] of acts) await rejectsWith(act, 'forbidden', 'permission_missing', name);
    assert.deepEqual(f.ledger.types(), acts.map(() => 'identity.access.denied'));
    assert.ok(!f.storage.calls.some((call) => call.startsWith('set ')), 'nothing was written');
  });
});

describe('keys end', () => {
  it('a key that has expired or was revoked is not rotated', async () => {
    const f = fixture();
    const short = await f.apiKeys.issue(f.bank, { name: 'trial', expiresInDays: 1, by: ADMIN });
    f.clock.advance(40 * DAY_MS);
    await rejectsWith(f.apiKeys.rotate(f.bank, short.info.id, { by: ADMIN }), 'conflict');
    assert.equal((await f.apiKeys.list(f.bank)).items.length, 1, 'no key came of it');
  });

  it('a rotated key lives as long as the one it replaces was issued for, never for ever', async () => {
    const f = fixture();
    const old = await f.apiKeys.issue(f.bank, { name: 'trial', expiresInDays: 2, by: ADMIN });
    f.clock.advance(DAY_MS);
    const next = await f.apiKeys.rotate(f.bank, old.info.id, { by: ADMIN });
    assert.equal(next.info.expiresAt, new Date(START + 3 * DAY_MS).toISOString());
    assert.equal((await f.apiKeys.rotate(f.bank, next.info.id, { by: ADMIN, expiresInDays: 5 })).info.expiresAt, new Date(START + 6 * DAY_MS).toISOString());
    f.clock.advance(5 * DAY_MS + 1);
    await rejectsWith(f.authenticate(f.bank, { kind: 'api_key', key: next.key }), 'unauthenticated');
  });

  it('an overlap changes when the old key ends, never to later than it would have, and the ledger says so', async () => {
    const f = fixture();
    const old = await f.apiKeys.issue(f.bank, { name: 'site', expiresInDays: 1, by: ADMIN });
    const next = await f.apiKeys.rotate(f.bank, old.info.id, { by: ADMIN, overlapHours: 48 });
    assert.equal((await f.apiKeys.get(f.bank, old.info.id))?.expiresAt, old.info.expiresAt, 'the overlap does not extend the old key');
    const again = await f.apiKeys.rotate(f.bank, next.info.id, { by: ADMIN, overlapHours: 2 });
    const entry = f.ledger.last('identity.api_key.expiry_set');
    assert.deepEqual([entry.subject, entry.data], [`api-key:${next.info.id}`, { id: next.info.id, expiresAt: new Date(START + 2 * 3_600_000).toISOString(), replacedBy: again.info.id }]);
    assert.equal(f.ledger.types().filter((type) => type === 'identity.api_key.expiry_set').length, 2);
  });
});

describe('a sign-in within the tolerated difference between clocks', () => {
  it('is refused by every authorize once the token\'s own expiry has passed, and each refusal is recorded', async () => {
    const f = fixture();
    const ed = testIssuer();
    await f.issuers.put(f.bank, { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [ed.jwk] }, subjectKind: 'customer' }, OPERATOR);
    f.clock.advance(600_000 + 30_000);
    const who = await f.authenticate(f.bank, { kind: 'bearer', token: secret(ed.mint()) });
    f.ledger.entries.length = 0;
    await rejectsWith(f.authorize(f.bank, who, 'chat.use'), 'unauthenticated', 'principal_expired');
    assert.deepEqual([f.ledger.last('identity.access.denied').data, f.ledger.entries.length], [{ reason: 'principal_expired' }, 1]);
  });
});
