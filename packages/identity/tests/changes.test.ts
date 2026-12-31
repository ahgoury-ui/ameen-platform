/** Issuers and host names as changes for two people: what they contain, who may ask and approve, and what they are applied over. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ActorRef, JsonObject, Principal } from '@ameen/kernel';
import { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE, type IdentityChangeKind } from '../src/index.js';
import { ADMIN, AUDIENCE, BANK, HOTEL, OPERATOR, fixture, rejectsWith, secret, staffOf, testIssuer, type Fixture } from './fakes.js';

const keys = testIssuer('staff-1');
const ISSUER = 'https://staff.demo-bank.example';
const config = (more: object = {}) => ({ issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [keys.jwk] }, subjectKind: 'staff', roleClaim: 'groups', roleMap: { 'sec-team': 'security' }, ...more });
const SAM = staffOf(BANK, 'staff-sam', ['security']);
const by: ActorRef = { kind: 'staff', id: 'staff-sam' };
const kindOf = (f: Fixture, name: string): IdentityChangeKind => {
  const kind = f.changes.kinds.find((one) => one.kind === name);
  assert.ok(kind);
  return kind;
};
const apply = (f: Fixture, name: string, payload: JsonObject): Promise<void> => kindOf(f, name).apply(f.bank, { payload, appliedBy: by });
const signIn = (f: Fixture, sub = 'staff-sam'): Promise<Principal> => f.authenticate(f.bank, { kind: 'bearer', token: secret(keys.mint({ iss: ISSUER, sub, groups: ['sec-team'] })) });

describe('an issuer as a change for two people', () => {
  it('is added, replaced and removed without the operator, each time only over what the change was asked for', async () => {
    const f = fixture();
    const add = await f.changes.issuer(f.bank, { config: config() });
    assert.equal(add['replaces'], null);
    await apply(f, ISSUER_CHANGE, add);
    assert.deepEqual((await signIn(f)).roles, ['security']);
    // Asked for the state without an issuer; now there is one.
    await rejectsWith(apply(f, ISSUER_CHANGE, { ...add, config: config({ roleMap: {} }) as JsonObject }), 'conflict');
    const change = await f.changes.issuer(f.bank, { config: config({ audiences: [AUDIENCE, 'second'] }) });
    const remove = await f.changes.issuer(f.bank, { remove: ISSUER });
    await apply(f, ISSUER_CHANGE, change);
    await rejectsWith(apply(f, ISSUER_CHANGE, remove), 'conflict');
    assert.equal((await f.issuers.list(f.bank)).length, 1);
    await apply(f, ISSUER_CHANGE, await f.changes.issuer(f.bank, { remove: ISSUER }));
    await rejectsWith(signIn(f), 'unauthenticated', 'issuer_unknown');
  });

  it('gives no role that the one who asks, or the one who approves, does not hold', async () => {
    const f = fixture();
    const payload = await f.changes.issuer(f.bank, { config: config({ roleMap: { everyone: 'tenant_admin' } }) });
    const kind = kindOf(f, ISSUER_CHANGE);
    await rejectsWith(kind.permits?.(f.bank, SAM, payload) ?? Promise.resolve(), 'forbidden', 'grant_exceeds_own');
    await kind.permits?.(f.bank, ADMIN, payload);
    await kind.permits?.(f.bank, SAM, await f.changes.issuer(f.bank, { config: config() }));
  });

  it('cannot carry a platform role, the issuer of another tenant, or a member nobody looked at', async () => {
    const f = fixture();
    const kind = kindOf(f, ISSUER_CHANGE);
    await rejectsWith(f.changes.issuer(f.bank, { config: config({ roleMap: { all: 'platform:owner' } }) }), 'validation_failed');
    await f.issuers.put(f.hotel, config(), staffOf(HOTEL, 'platform:op-1', ['platform:owner']));
    await rejectsWith(apply(f, ISSUER_CHANGE, await f.changes.issuer(f.bank, { config: config() })), 'conflict');
    assert.deepEqual(await f.issuers.list(f.bank), []);
    const good = await f.changes.issuer(f.bank, { config: config() });
    for (const bad of [{ ...good, note: 'and more' }, { ...good, replaces: 'anything' }, { ...good, action: 'both' }, { config: good['config'] as JsonObject }]) {
      assert.throws(() => kind.subjectOf(bad as JsonObject), { code: 'validation_failed' });
    }
  });

  it('says how staff sign in to the console, and customers for a channel without a sign-in; the two are never offered for each other', async () => {
    const f = fixture();
    const signInOf = { clientId: AUDIENCE, authorizationEndpoint: 'https://staff.demo-bank.example/authorize', tokenEndpoint: 'https://staff.demo-bank.example/token' };
    await apply(f, ISSUER_CHANGE, await f.changes.issuer(f.bank, { config: config({ signIn: signInOf }) }));
    assert.deepEqual((await f.signInIssuers(f.bank)).map(({ signIn: one }) => one), [signInOf]);
    assert.deepEqual([await f.signInIssuers(f.hotel), await f.signInIssuers(undefined)], [[], []]);
    for (const bad of [{ ...signInOf, clientId: 'other' }, { ...signInOf, tokenEndpoint: 'http://token.example/' }, { ...signInOf, clientSecret: 'x' }, { ...signInOf, scope: 'a"b' }]) {
      await rejectsWith(f.changes.issuer(f.bank, { config: config({ signIn: bad }) }), 'validation_failed');
    }
    assert.ok(await f.changes.issuer(f.bank, { config: config({ subjectKind: 'service' }) }));
    await rejectsWith(f.changes.issuer(f.bank, { config: config({ subjectKind: 'service', signIn: signInOf }) }), 'validation_failed');
    assert.deepEqual(await f.customerSignInIssuers(f.bank), []);
    const theirs = { issuer: 'https://customers.demo-bank.example', audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [keys.jwk] }, subjectKind: 'customer', signIn: signInOf };
    await apply(f, ISSUER_CHANGE, await f.changes.issuer(f.bank, { config: theirs }));
    assert.deepEqual((await f.customerSignInIssuers(f.bank)).map(({ issuer }) => issuer), [theirs.issuer]);
    assert.deepEqual((await f.signInIssuers(f.bank)).map(({ issuer }) => issuer), [ISSUER], 'customers are not offered the console');
  });
});

describe('a host name as a change for two people', () => {
  it('is bound only when the DNS says so, for this tenant and this name', async () => {
    const dns = new Map<string, string>();
    const f = fixture({ hostProof: async (record, expected) => dns.get(record) === expected });
    const payload = await f.changes.host(f.bank, { action: 'bind', host: 'Chat.Bank.example' });
    const { record, value } = f.changes.hostChallenge(f.bank, 'chat.bank.example');
    assert.equal(record, '_ameen-host.chat.bank.example');
    await rejectsWith(apply(f, HOST_CHANGE, payload), 'conflict');
    dns.set(record, f.changes.hostChallenge(f.hotel, 'chat.bank.example').value);
    await rejectsWith(apply(f, HOST_CHANGE, payload), 'conflict');
    assert.deepEqual(await f.hosts.list(f.bank), []);
    dns.set(record, value);
    await apply(f, HOST_CHANGE, payload);
    assert.equal(await f.resolveTenant({ host: 'chat.bank.example', credential: { kind: 'none' } }), BANK);
    await apply(f, HOST_CHANGE, await f.changes.host(f.bank, { action: 'unbind', host: 'chat.bank.example' }));
    assert.deepEqual(await f.hosts.list(f.bank), []);
  });

  it('releases the binding it was asked for, not one that was made later', async () => {
    const f = fixture();
    const assign = async (): Promise<void> => apply(f, HOST_ASSIGN, await f.changes.host(f.bank, { action: 'assign', host: 'chat.bank.example' }));
    await assign();
    const [first, second] = [await f.changes.host(f.bank, { action: 'unbind', host: 'chat.bank.example' }), await f.changes.host(f.bank, { action: 'unbind', host: 'chat.bank.example' })];
    await apply(f, HOST_CHANGE, first);
    const late = await f.changes.host(f.bank, { action: 'assign', host: 'chat.bank.example' });
    await assign();
    // At the same moment and by the same people, and still another binding.
    await rejectsWith(apply(f, HOST_CHANGE, second), 'conflict');
    await rejectsWith(apply(f, HOST_ASSIGN, late), 'conflict');
    assert.deepEqual(await f.hosts.list(f.bank), ['chat.bank.example']);
    assert.throws(() => kindOf(f, HOST_CHANGE).subjectOf({ action: 'unbind', host: 'chat.bank.example' }), { code: 'validation_failed' });
    await rejectsWith(f.changes.host(f.bank, { action: 'unbind', host: 'other.bank.example' }), 'conflict');
  });

  it('without a reader of the DNS is the operator\'s, and the operator needs no record', async () => {
    const f = fixture();
    await rejectsWith(apply(f, HOST_CHANGE, { action: 'bind', host: 'chat.bank.example', replaces: null }), 'conflict');
    assert.equal(kindOf(f, HOST_ASSIGN).proposePermission, 'platform.tenants.manage');
    await apply(f, HOST_ASSIGN, { host: 'chat.bank.example', replaces: null });
    assert.deepEqual(await f.hosts.list(f.bank), ['chat.bank.example']);
    assert.throws(() => kindOf(f, HOST_ASSIGN).subjectOf({ host: 'a.example', replaces: null, also: 'b.example' }), { code: 'validation_failed' });
  });
});

describe('a key issued with a key', () => {
  it('stops working when the service or the person at the start of the chain is disabled', async () => {
    const f = fixture();
    const service = { ...staffOf(BANK, 'svc-ci', ['tenant_admin']), kind: 'service' } as Principal;
    const presented = (key: Awaited<ReturnType<Fixture['apiKeys']['issue']>>['key']) => f.authenticate(f.bank, { kind: 'api_key', key });
    const first = await f.apiKeys.issue(f.bank, { name: 'first', roles: ['security'], by: service });
    const second = await f.apiKeys.issue(f.bank, { name: 'second', roles: ['security'], by: await presented(first.key) });
    const third = await f.apiKeys.issue(f.bank, { name: 'third', roles: ['service'], by: await presented(second.key) });
    assert.equal((await presented(third.key)).kind, 'service');
    await f.roles.assign(f.bank, { subject: { kind: 'service', id: 'svc-ci' }, roles: [], status: 'disabled', by: ADMIN });
    for (const { key } of [first, second, third]) await rejectsWith(presented(key), 'forbidden', 'issuer_disabled');
  });
});

describe('lists for administration', () => {
  it('role assignments, agents and exchanges are listed for one tenant, in pages', async () => {
    const f = fixture();
    for (const id of ['staff-a', 'staff-b', 'staff-c']) await f.roles.assign(f.bank, { subject: { kind: 'staff', id }, roles: ['business'], by: ADMIN });
    const first = await f.roles.list(f.bank, { limit: 2 });
    const second = await f.roles.list(f.bank, { limit: 2, ...(first.cursor === undefined ? {} : { cursor: first.cursor }) });
    assert.deepEqual([...first.items, ...second.items].map(({ subject }) => subject.id).sort(), ['staff-a', 'staff-b', 'staff-c']);
    await f.agents.register(f.bank, { id: 'helper', displayName: 'Helper', scopes: ['action:orders.*'], by: ADMIN });
    assert.deepEqual((await f.agents.list(f.bank)).items.map(({ id }) => id), ['helper']);
    await f.exchanges.configure(f.bank, { audience: 'orders', exchanger: 'token-service', by: ADMIN });
    assert.deepEqual((await f.exchanges.list(f.bank)).map(({ audience }) => audience), ['orders']);
    assert.deepEqual([(await f.roles.list(f.hotel)).items, (await f.agents.list(f.hotel)).items, await f.exchanges.list(f.hotel)], [[], [], []]);
    await rejectsWith(f.authorize(f.bank, OPERATOR, 'nothing.known'), 'forbidden');
  });
});
