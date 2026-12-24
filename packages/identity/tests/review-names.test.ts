/**
 * Names that many tenants could claim: host names and issuer names. Who may enter one, what is
 * reserved, and that a tenant can only release what is its own. Also: what a refused request costs
 * in time, and that one sender cannot hold up another at the key cache.
 */
import { createManualClock, cryptoRegistry, platformScope, type TenantId } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRecorder } from '../src/common.js';
import { checkIssuerConfig, createIdentity, createKeySource, type IssuerConfig } from '../src/index.js';
import { ADMIN, AUDIENCE, BANK, HOTEL, ISSUER, MINUTE, OPERATOR, START, adminOf, fixture, operatorOf, rejectsWith, secret, testIssuer } from './fakes.js';

const ed = testIssuer();
const issuer = (name: string, subjectKind = 'customer', more: object = {}) => ({ issuer: name, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [ed.jwk] }, subjectKind, ...more });
const SHARED = 'api.platform.example';
/** Resolves after so many turns of the event loop. A test races it against what must not wait, so that a wait shows as a failure and never as a test that hangs; no real time is involved. */
async function turns(count: number): Promise<'still waiting'> {
  for (let n = 0; n < count; n += 1) await new Promise((resolve) => setImmediate(resolve));
  return 'still waiting';
}

describe('host names', () => {
  it('a tenant cannot bind a host name on its own: that is the platform operator\'s act', async () => {
    const f = fixture();
    await rejectsWith(f.hosts.bind(f.hotel, SHARED, adminOf(HOTEL)), 'forbidden', 'permission_missing');
    await rejectsWith(f.hosts.bind(f.hotel, SHARED, OPERATOR), 'forbidden', 'other_tenant');
    assert.deepEqual(await f.hosts.list(f.hotel), []);
    const key = (await f.apiKeys.issue(f.bank, { name: 'site', by: ADMIN })).key;
    assert.equal(await f.resolveTenant({ credential: { kind: 'api_key', key }, host: SHARED }), BANK, 'the shared address still serves the bank\'s key');
    await rejectsWith(f.resolveTenant({ credential: { kind: 'none' }, host: SHARED }), 'tenant_missing');
  });

  it('reserved names are bound to nobody, by anybody', async () => {
    const f = fixture({ reservedHosts: [SHARED, '.internal.example', 'Console.Platform.example'] });
    for (const host of [SHARED, 'API.platform.example:443', 'x.internal.example', 'a.b.internal.example', 'internal.example', 'console.platform.example']) {
      await rejectsWith(f.hosts.bind(f.hotel, host, operatorOf(HOTEL)), 'conflict', undefined, host);
      await rejectsWith(f.resolveTenant({ credential: { kind: 'none' }, host }), 'tenant_missing', undefined, host);
    }
    assert.equal(await f.hosts.bind(f.hotel, 'notinternal.example', operatorOf(HOTEL)), 'notinternal.example');
    assert.equal(await f.hosts.bind(f.hotel, 'chat.demo-hotel.example', operatorOf(HOTEL)), 'chat.demo-hotel.example');
    assert.throws(() => fixture({ reservedHosts: ['not a host'] }), { code: 'validation_failed' });
    // A name bound before it was reserved stops resolving once it is.
    const later = createIdentity({ storage: f.storage, platform: f.platform, ledger: f.ledger, clock: f.clock, crypto: cryptoRegistry, reservedHosts: ['chat.demo-hotel.example'] });
    assert.equal(await f.resolveTenant({ credential: { kind: 'none' }, host: 'chat.demo-hotel.example' }), HOTEL);
    await rejectsWith(later.resolveTenant({ credential: { kind: 'none' }, host: 'chat.demo-hotel.example' }), 'tenant_missing');
  });

  it('a tenant releases only a name that is still its own', async () => {
    const f = fixture();
    const host = 'chat.shared.example';
    await f.hosts.bind(f.bank, host, OPERATOR);
    // The release fails half way: the directory entry is gone, the tenant's own note of it stays.
    f.storage.failing = (call) => call === `delete ${BANK} identity.hosts`;
    await rejectsWith(f.hosts.unbind(f.bank, host, ADMIN), 'unavailable');
    f.storage.failing = undefined;
    await f.hosts.bind(f.hotel, host, operatorOf(HOTEL));
    assert.equal(await f.hosts.unbind(f.bank, host, ADMIN), true, 'the bank\'s own note is removed');
    assert.equal(await f.resolveTenant({ credential: { kind: 'none' }, host }), HOTEL, 'and the name stays the hotel\'s');
    assert.deepEqual(await f.hosts.list(f.bank), []);
  });
});

describe('issuer names', () => {
  it('a name the tenant does not hold yet is entered by the platform operator; its own issuer it configures itself', async () => {
    const f = fixture();
    await rejectsWith(f.issuers.put(f.hotel, issuer(ISSUER), adminOf(HOTEL)), 'forbidden', 'permission_missing');
    assert.deepEqual(await f.issuers.list(f.hotel), []);
    await f.issuers.put(f.bank, issuer(ISSUER), OPERATOR);
    assert.equal((await f.issuers.put(f.bank, issuer(ISSUER, 'customer', { stepUpAcr: ['mfa'] }), ADMIN)).stepUpAcr?.[0], 'mfa');
    await rejectsWith(f.issuers.put(f.bank, issuer('https://other.example', 'staff'), ADMIN), 'forbidden', 'permission_missing');
  });

  it('a tenant removes only an issuer name that is still its own', async () => {
    const f = fixture();
    await f.issuers.put(f.bank, issuer(ISSUER), OPERATOR);
    const key = f.platform.directoryKeys('oidc-issuer')[0] as string;
    // The directory names another tenant by now, while the bank still has its own record.
    await f.platform.directory.unbind(platformScope(), 'oidc-issuer', key);
    await f.platform.directory.bind(platformScope(), 'oidc-issuer', key, HOTEL as TenantId);
    assert.equal(await f.issuers.remove(f.bank, ISSUER, ADMIN), true);
    assert.equal(await f.platform.directory.resolve(platformScope(), 'oidc-issuer', key), HOTEL);
    assert.deepEqual(await f.issuers.list(f.bank), []);
  });

  it('two issuers added at the same moment cannot both sign in one kind of subject', async () => {
    const f = fixture();
    const results = await Promise.allSettled([f.issuers.put(f.bank, issuer('https://one.example', 'staff'), OPERATOR), f.issuers.put(f.bank, issuer('https://two.example', 'staff'), OPERATOR)]);
    assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
    assert.equal((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason.code, 'conflict');
    assert.equal((await f.issuers.list(f.bank)).length, 1);
    // The place is free again once its issuer is removed, and follows an issuer that changes its kind.
    const kept = (await f.issuers.list(f.bank))[0] as IssuerConfig;
    await f.issuers.put(f.bank, issuer(kept.issuer, 'service'), ADMIN);
    await f.issuers.put(f.bank, issuer('https://three.example', 'staff'), OPERATOR);
    await rejectsWith(f.issuers.put(f.bank, issuer('https://four.example', 'service'), OPERATOR), 'conflict');
    assert.equal(await f.issuers.remove(f.bank, kept.issuer, ADMIN), true);
    await f.issuers.put(f.bank, issuer('https://four.example', 'service'), OPERATOR);
  });

  it('a role map may hold as many entries as an issuer configuration allows', async () => {
    const f = fixture();
    const map = (size: number) => Object.fromEntries(Array.from({ length: size }, (_, n) => [`group-${n}`, n % 2 === 0 ? 'risk' : 'auditor']));
    assert.equal(Object.keys((await f.issuers.put(f.bank, issuer(ISSUER, 'staff', { roleClaim: 'groups', roleMap: map(17) }), OPERATOR)).roleMap ?? {}).length, 17);
    await f.issuers.put(f.bank, issuer(ISSUER, 'staff', { roleClaim: 'groups', roleMap: map(64) }), ADMIN);
    await rejectsWith(f.issuers.put(f.bank, issuer(ISSUER, 'staff', { roleClaim: 'groups', roleMap: map(65) }), ADMIN), 'validation_failed');
  });
});

describe('what a refused request costs', () => {
  it('the answer does not wait for the record, whether the tenant named exists or not, and the record is not lost', async () => {
    const f = fixture();
    const key = (await f.apiKeys.issue(f.bank, { name: 'site', by: ADMIN })).key.reveal();
    f.ledger.entries.length = 0;
    const wrong = secret(`${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`);
    await rejectsWith(f.resolveTenant({ credential: { kind: 'api_key', key: wrong } }), 'unauthenticated', 'secret_wrong');
    assert.equal(f.ledger.entries.length, 0, 'a tenant that exists: nothing was written before the answer');
    await f.settled();
    assert.equal(f.ledger.entries.length, 1);
    await rejectsWith(f.resolveTenant({ credential: { kind: 'api_key', key: secret(key.replace(BANK, 'demo-clinic')) } }), 'unauthenticated', 'key_unknown');
    assert.equal(f.ledger.entries.length, 1, 'a tenant that does not: the same');
    await f.settled();
    assert.deepEqual(f.ledger.entries.map((entry) => [entry.tenantId, entry.type, entry.data?.['reason']]), [[BANK, 'identity.tenant.refused', 'secret_wrong'], ['platform', 'identity.tenant.refused', 'key_unknown']]);
    assert.equal(f.droppedRecords(), 0);
  });

  it('a ledger that does not answer holds up no refusal', async () => {
    const f = fixture();
    f.ledger.append = () => new Promise(() => undefined);
    f.ledger.appendPlatform = () => new Promise(() => undefined);
    // Bounded by turns of the event loop, not by time: were the answer to wait for the record, this would say so and not hang.
    for (const credential of [{ kind: 'bearer', token: secret(ed.mint({ iss: 'https://nobody.example' })) }, { kind: 'bearer', token: secret('junk') }] as const) {
      const answer = f.resolveTenant({ credential }).then(() => 'resolved', (error: { code?: string }) => String(error.code));
      assert.equal(await Promise.race([answer, turns(200)]), 'unauthenticated');
    }
  });

  it('records waiting to be written are bounded, and the ones dropped are counted', async () => {
    const recorder = createRecorder(2);
    const written: number[] = [];
    for (let n = 0; n < 5; n += 1) recorder.later(async () => void written.push(n));
    recorder.later(() => Promise.reject(new Error('ledger down')));
    assert.deepEqual([written, recorder.dropped()], [[], 4]);
    await recorder.settled();
    assert.deepEqual(written, [0, 1]);
    recorder.later(async () => void written.push(9));
    await recorder.settled();
    assert.deepEqual([written, recorder.dropped()], [[0, 1, 9], 4]);
  });
});

describe('the key cache under a sender without a valid token', () => {
  const URI = 'https://id.demo-bank.example/keys';
  const config = checkIssuerConfig({ issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwksUri: URI, subjectKind: 'customer' });

  function setup() {
    const clock = createManualClock(START);
    const state = { fetches: 0, hang: false, timers: [] as { ms: number; fire: () => void }[] };
    const fetcher = (): Promise<string> => {
      state.fetches += 1;
      return state.hang ? new Promise(() => undefined) : Promise.resolve(JSON.stringify({ keys: [ed.jwk] }));
    };
    const wait = (ms: number): Promise<void> => new Promise((resolve) => void state.timers.push({ ms, fire: resolve }));
    return { clock, state, source: createKeySource({ fetcher, clock, wait, fetchTimeoutMs: 7000 }) };
  }

  it('a key that is cached and fresh is served while a refresh someone else caused is still under way', async () => {
    const { clock, state, source } = setup();
    assert.equal((await source.keysFor(config, 'ed-1')).length, 1);
    clock.advance(MINUTE);
    state.hang = true;
    const unknown = source.keysFor(config, 'never-heard-of');
    assert.equal(state.fetches, 2, 'the unknown key id started a refresh that does not answer');
    const served = await Promise.race([source.keysFor(config, 'ed-1'), turns(200)]);
    assert.equal(served === 'still waiting' ? served : served.length, 1, 'the valid sign-in does not wait for it');
    // The wait for the issuer ends by the injected time, also for a fetcher that has no limit of its own.
    const timer = state.timers.at(-1);
    assert.equal(timer?.ms, 7000);
    timer?.fire();
    assert.deepEqual(await Promise.race([unknown, turns(200)]), []);
    assert.equal((await source.keysFor(config, 'ed-1')).length, 1);
    assert.equal(state.fetches, 2);
  });

  it('with no keys yet, a fetch that never answers ends as unavailable when its time is up', async () => {
    const { state, source } = setup();
    state.hang = true;
    const pending = [source.keysFor(config, 'ed-1'), source.keysFor(config, 'ed-1')];
    assert.equal(state.timers.length, 1, 'the fetch is under a limit');
    state.timers.at(-1)?.fire();
    for (const one of pending) assert.equal(await Promise.race([one.then(() => 'answered', (error: { code?: string }) => String(error.code)), turns(200)]), 'unavailable');
    assert.equal(state.fetches, 1);
  });
});
