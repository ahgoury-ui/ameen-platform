/**
 * Review round 3. Two administrative acts at the same moment: what one decided from an earlier
 * read must not be written over what the other did meanwhile. The steps of one caller are put
 * between the steps of another through the fake store's hooks, in a fixed order and without time.
 */
import { createManualClock, tenantScope, type AuditEntry, type Principal } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DROPPED_TYPE, createRecorder } from '../src/recorder.js';
import { ADMIN, AUDIENCE, BANK, OPERATOR, START, fixture, rejectsWith, secret, staffOf, testIssuer, type Fixture } from './fakes.js';

const keys = testIssuer('staff-1');
const leaked = testIssuer('leaked-1');
const STAFF_ISSUER = 'https://staff.demo-bank.example';
const config = (more: object = {}) => ({ issuer: STAFF_ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [keys.jwk] }, subjectKind: 'staff', roleClaim: 'groups', roleMap: { 'sec-team': 'security' }, ...more });
/** The configuration the operator is about to replace: a signing key that leaked, and a group mapped to an administrator. */
const OLD = config({ jwks: { keys: [leaked.jwk] }, roleMap: { 'sec-team': 'security', everyone: 'tenant_admin' } });
const SAM = staffOf(BANK, 'staff-sam', ['security']);
const OPERATOR_2 = staffOf(BANK, 'platform:op-2', ['platform:owner']);
const bearer = (token: string) => ({ kind: 'bearer' as const, token: secret(token) });

/** Runs `step` once, when the store is first asked for `call`: before the call is carried out, or after it. */
function once(f: Fixture, when: 'before' | 'after', call: string, step: () => Promise<unknown>): { ran(): boolean } {
  let ran = false;
  f.storage[when] = async (made) => {
    if (ran || made !== call) return;
    ran = true;
    await step();
  };
  return { ran: () => ran };
}

const outcome = (run: Promise<unknown>): Promise<string> => run.then(() => 'done', (error: { code?: string }) => String(error.code));

describe('an issuer changed by two at once', () => {
  it('putting the configuration an issuer has cannot bring it back after the operator changed it', async () => {
    const f = fixture();
    await f.issuers.put(f.bank, OLD, OPERATOR);
    f.ledger.entries.length = 0;
    // Sam has read the old configuration and found his own equal to it; now the operator's change lands.
    const between = once(f, 'after', `get ${BANK} identity.issuers`, () => f.issuers.put(f.bank, config(), OPERATOR));
    await f.issuers.put(f.bank, OLD, SAM);
    assert.ok(between.ran());
    assert.deepEqual((await f.issuers.list(f.bank)).map((stored) => [stored.roleMap, (stored.jwks?.keys[0] as { kid: string }).kid]), [[{ 'sec-team': 'security' }, 'staff-1']], 'the operator\'s configuration stands');
    await rejectsWith(f.authenticate(f.bank, bearer(leaked.mint({ iss: STAFF_ISSUER, sub: 'staff-sam', groups: ['everyone'] }))), 'unauthenticated');
    assert.deepEqual(f.ledger.types(), ['identity.issuer.configured', 'identity.authentication.refused'], 'and the ledger shows one change, the operator\'s');
  });

  it('nor bring back an issuer the operator removed meanwhile', async () => {
    const f = fixture();
    await f.issuers.put(f.bank, OLD, OPERATOR);
    // Sam's put has read the configuration and asked the directory whose the issuer is; then the removal lands.
    let ran = false;
    f.platform.afterResolve = async () => {
      if (ran) return;
      ran = true;
      await f.issuers.remove(f.bank, STAFF_ISSUER, OPERATOR);
    };
    await f.issuers.put(f.bank, OLD, SAM);
    assert.ok(ran);
    assert.deepEqual(await f.issuers.list(f.bank), []);
    await rejectsWith(f.authenticate(f.bank, bearer(leaked.mint({ iss: STAFF_ISSUER, sub: 'staff-sam', groups: ['everyone'] }))), 'unauthenticated', 'issuer_unknown');
  });

  it('putting what an issuer has writes nothing and records nothing', async () => {
    const f = fixture();
    await f.issuers.put(f.bank, config(), OPERATOR);
    f.ledger.entries.length = 0;
    f.storage.calls.length = 0;
    assert.equal((await f.issuers.put(f.bank, config(), SAM)).issuer, STAFF_ISSUER);
    assert.deepEqual([f.ledger.entries.length, f.storage.calls.filter((call) => !call.startsWith('get '))], [0, []]);
  });

  it('of two operators changing one issuer at once, one is refused; and a removal does not take away a change it has not seen', async () => {
    const f = fixture();
    await f.issuers.put(f.bank, OLD, OPERATOR);
    once(f, 'after', `get ${BANK} identity.issuers`, () => f.issuers.put(f.bank, config(), OPERATOR_2));
    assert.equal(await outcome(f.issuers.put(f.bank, config({ roleMap: { everyone: 'tenant_admin' } }), OPERATOR)), 'conflict');
    assert.deepEqual((await f.issuers.list(f.bank))[0]?.roleMap, { 'sec-team': 'security' }, 'the change that was written first stands');
    assert.equal(f.ledger.last('identity.issuer.configured_failed').data?.['failure'], 'conflict');

    once(f, 'after', `get ${BANK} identity.issuers`, () => f.issuers.put(f.bank, config({ audiences: [AUDIENCE, 'second'] }), OPERATOR_2));
    assert.equal(await outcome(f.issuers.remove(f.bank, STAFF_ISSUER, ADMIN)), 'conflict');
    assert.deepEqual((await f.issuers.list(f.bank))[0]?.audiences, [AUDIENCE, 'second']);
    f.storage.after = undefined;
    assert.equal(await f.issuers.remove(f.bank, STAFF_ISSUER, ADMIN), true);
  });

  it('of two issuers added for one kind at the same moment, one is refused and one signs people in, wherever the second falls among the steps of the first', async () => {
    const other = { ...config(), issuer: 'https://second.demo-bank.example' };
    let steps = 0;
    for (let at = 0; at <= steps; at += 1) {
      const f = fixture();
      let seen = 0;
      let second: string | undefined;
      f.storage.before = async () => {
        if ((seen += 1) !== at + 1 || second !== undefined) return;
        second = 'running';
        second = await outcome(f.issuers.put(f.bank, other, OPERATOR_2));
      };
      const first = await outcome(f.issuers.put(f.bank, config(), OPERATOR));
      f.storage.before = undefined;
      if (at === 0) steps = seen - 1;
      if (second === undefined) continue;
      assert.deepEqual([first, second].sort(), ['conflict', 'done'], `second at step ${at}`);
      const live = first === 'done' ? STAFF_ISSUER : other.issuer;
      assert.deepEqual((await f.issuers.list(f.bank)).map((stored) => stored.issuer), [live], `step ${at}`);
      for (const iss of [STAFF_ISSUER, other.issuer]) {
        const signedIn = await outcome(f.authenticate(f.bank, bearer(keys.mint({ iss, sub: 'staff-sam' }))));
        assert.equal(signedIn, iss === live ? 'done' : 'unauthenticated', `step ${at} ${iss}`);
      }
    }
    assert.ok(steps > 4, 'the second addition was tried at every step');
  });

  it('an addition that stopped before it had its place signs nobody in and holds nobody up; one whose answer was lost is not reported as failed', async () => {
    const f = fixture();
    f.storage.failing = (call) => call.startsWith(`set ${BANK} identity.issuer-slots`) || call.startsWith(`delete ${BANK} identity.issuers`);
    assert.equal(await outcome(f.issuers.put(f.bank, config(), OPERATOR)), 'unavailable');
    f.storage.failing = undefined;
    assert.deepEqual(await f.issuers.list(f.bank), []);
    await rejectsWith(f.authenticate(f.bank, bearer(keys.mint({ iss: STAFF_ISSUER, sub: 'staff-sam' }))), 'unauthenticated', 'issuer_unknown');
    const other = { ...config(), issuer: 'https://second.demo-bank.example' };
    assert.equal(await outcome(f.issuers.put(f.bank, other, OPERATOR)), 'done');
    assert.equal(await outcome(f.issuers.put(f.bank, config(), OPERATOR)), 'conflict');
    assert.equal(await f.issuers.remove(f.bank, other.issuer, OPERATOR), true);
    f.storage.after = async (made) => {
      if (made !== `set ${BANK} identity.issuer-slots`) return;
      f.storage.after = undefined;
      throw new Error('the answer was lost');
    };
    assert.equal(await outcome(f.issuers.put(f.bank, config(), OPERATOR)), 'done');
    assert.deepEqual((await f.issuers.list(f.bank)).map((stored) => stored.issuer), [STAFF_ISSUER]);
  });

  it('a change of kind that fails gives back the place of the new kind', async () => {
    const f = fixture();
    await f.issuers.put(f.bank, config(), OPERATOR);
    let writes = 0;
    f.storage.failing = (call) => call === `set ${BANK} identity.issuers` && (writes += 1) === 1;
    assert.equal(await outcome(f.issuers.put(f.bank, config({ subjectKind: 'service', roleClaim: undefined, roleMap: undefined }), OPERATOR)), 'unavailable');
    f.storage.failing = undefined;
    assert.equal((await f.issuers.list(f.bank))[0]?.subjectKind, 'staff');
    assert.equal((await f.issuers.put(f.bank, { issuer: 'https://services.demo-bank.example', audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [keys.jwk] }, subjectKind: 'service' }, OPERATOR)).subjectKind, 'service', 'the place for services is free');
    assert.equal(await outcome(f.issuers.put(f.bank, { ...config(), issuer: 'https://another.example' }, OPERATOR)), 'conflict', 'and the place for staff is still the first issuer\'s');
  });
});

describe('keys and a revocation at the same moment', () => {
  const signIn = (f: Fixture, issued: { key: Principal['subjectToken'] }): Promise<Principal> => f.authenticate(f.bank, { kind: 'api_key', key: issued.key as never });

  it('a key issued with a key that is revoked while it is being issued does not survive', async () => {
    const f = fixture();
    const parent = await f.apiKeys.issue(f.bank, { name: 'parent', roles: ['security'], by: ADMIN });
    const asParent = await signIn(f, parent);
    // The request with the parent key is already authenticated; the revocation runs, finds nothing issued, and ends; then the child is written.
    const between = once(f, 'before', `set ${BANK} identity.api-keys`, () => f.apiKeys.revoke(f.bank, parent.info.id, ADMIN));
    assert.equal(await outcome(f.apiKeys.issue(f.bank, { name: 'child', roles: ['security'], by: asParent })), 'conflict');
    assert.ok(between.ran());
    const all = (await f.apiKeys.list(f.bank)).items;
    assert.deepEqual(all.map((key) => [key.name, key.status]).sort(), [['child', 'revoked'], ['parent', 'revoked']]);
    assert.deepEqual(f.ledger.last('identity.api_key.revoked').data, { id: all.find((key) => key.name === 'child')?.id, reason: 'issuing_key_ended' });
  });

  it('a revocation reaches every key issued with a key, also when they are more than one page', async () => {
    const f = fixture();
    const parent = await f.apiKeys.issue(f.bank, { name: 'parent', roles: ['security'], by: ADMIN });
    const asParent = await signIn(f, parent);
    const children = [];
    for (let n = 0; n < 130; n += 1) children.push(await f.apiKeys.issue(f.bank, { name: `child-${n}`, roles: ['security'], by: asParent }));
    const grandchild = await f.apiKeys.issue(f.bank, { name: 'grandchild', by: await signIn(f, children[129] as never) });
    const apart = await f.apiKeys.issue(f.bank, { name: 'apart', by: ADMIN });
    await f.apiKeys.revoke(f.bank, parent.info.id, ADMIN);
    const statuses = new Map<string, number>();
    let cursor: string | undefined;
    do {
      const page = await f.apiKeys.list(f.bank, { limit: 50, ...(cursor === undefined ? {} : { cursor }) });
      for (const key of page.items) statuses.set(key.status, (statuses.get(key.status) ?? 0) + 1);
      cursor = page.cursor;
    } while (cursor !== undefined);
    assert.deepEqual([statuses.get('revoked'), statuses.get('active')], [132, 1]);
    await rejectsWith(signIn(f, grandchild), 'unauthenticated', 'key_revoked');
    assert.ok(await signIn(f, apart));
  });

  it('the keys of a service stop when the service is disabled', async () => {
    const f = fixture();
    const robot = staffOf(BANK, 'robot-1', ['security'], { kind: 'service' });
    const issued = await f.apiKeys.issue(f.bank, { name: 'of the robot', roles: ['security'], by: robot });
    assert.ok(await signIn(f, issued));
    await f.roles.assign(f.bank, { subject: { kind: 'service', id: 'robot-1' }, roles: [], status: 'disabled', by: ADMIN });
    await rejectsWith(signIn(f, issued), 'forbidden', 'issuer_disabled');
  });
});

describe('letting someone back in', () => {
  const dana = { kind: 'staff', id: 'staff-dana' } as const;
  async function bank(roleMap: Record<string, string>): Promise<Fixture> {
    const f = fixture();
    await f.issuers.put(f.bank, config({ roleMap }), OPERATOR);
    return f;
  }

  it('needs everything the person\'s sign-in could bring through the issuer\'s role map', async () => {
    const f = await bank({ 'sec-team': 'security', admins: 'tenant_admin' });
    await f.roles.assign(f.bank, { subject: dana, roles: [], status: 'disabled', by: ADMIN });
    await rejectsWith(f.roles.assign(f.bank, { subject: dana, roles: [], by: SAM }), 'forbidden', 'grant_exceeds_own');
    await rejectsWith(f.roles.assign(f.bank, { subject: dana, roles: [], status: 'active', by: SAM }), 'forbidden', 'grant_exceeds_own');
    assert.equal((await f.roles.assignment(f.bank, dana))?.status, 'disabled');
    await rejectsWith(f.authenticate(f.bank, bearer(keys.mint({ iss: STAFF_ISSUER, sub: 'staff-dana', groups: ['admins'] }))), 'forbidden', 'subject_disabled');
    // Changing what a disabled person is assigned, without letting them in, stays possible within the usual bound.
    assert.equal((await f.roles.assign(f.bank, { subject: dana, roles: ['security'], status: 'disabled', by: SAM })).status, 'disabled');
    assert.equal((await f.roles.assign(f.bank, { subject: dana, roles: [], by: ADMIN })).status, 'active');
  });

  it('and what they were last assigned; within that, whoever manages roles may', async () => {
    const f = await bank({ 'sec-team': 'security' });
    await f.roles.assign(f.bank, { subject: dana, roles: ['risk'], status: 'disabled', by: ADMIN });
    await rejectsWith(f.roles.assign(f.bank, { subject: dana, roles: [], by: SAM }), 'forbidden', 'grant_exceeds_own');
    await f.roles.assign(f.bank, { subject: dana, roles: ['security'], status: 'disabled', by: ADMIN });
    assert.equal((await f.roles.assign(f.bank, { subject: dana, roles: [], by: SAM })).status, 'active');
  });

  it('two assignments for one subject at once do not both hold', async () => {
    const f = await bank({ 'sec-team': 'security' });
    once(f, 'after', `get ${BANK} identity.assignments`, () => f.roles.assign(f.bank, { subject: dana, roles: [], status: 'disabled', by: ADMIN }));
    assert.equal(await outcome(f.roles.assign(f.bank, { subject: dana, roles: ['security'], by: SAM })), 'conflict');
    assert.equal((await f.roles.assignment(f.bank, dana))?.status, 'disabled', 'the disabling is not written over by an assignment that did not see it');
  });
});

describe('what was dropped is told while the flood lasts', () => {
  const scope = tenantScope(BANK);
  function setup(fail: (entry: AuditEntry, attempt: number) => boolean = () => false) {
    const clock = createManualClock(START);
    const written: AuditEntry[] = [];
    let attempts = 0;
    const recorder = createRecorder({ clock, maxWaiting: 2, wait: () => new Promise(() => undefined), write: async (_scope, entry) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (fail(entry, (attempts += 1))) throw new Error('ledger down');
      written.push(entry);
      // The flood goes on: for every record written, two more arrive.
      if (entry.type !== DROPPED_TYPE && written.length < 12) for (let n = 0; n < 2; n += 1) recorder.later(scope, 'identity.tenant.refused', 'tenant-resolution', {});
    } });
    return { written, recorder };
  }

  it('a summary is written between records, as soon as there is room, though the line never empties', async () => {
    const { written, recorder } = setup();
    for (let n = 0; n < 5; n += 1) recorder.later(scope, 'identity.tenant.refused', 'tenant-resolution', {});
    await recorder.settled();
    const types = written.map((entry) => entry.type);
    assert.equal(types.indexOf(DROPPED_TYPE), 0, 'the first summary does not wait for the flood to end');
    assert.ok(types.lastIndexOf('identity.tenant.refused') > 0 && types.at(-1) === DROPPED_TYPE, 'records follow it, and what was dropped after it is told at the end');
    assert.equal(written.filter((entry) => entry.type === DROPPED_TYPE).reduce((sum, entry) => sum + Number(entry.data?.['count']), 0), recorder.dropped(), 'every dropped record is in one summary');
  });

  it('a summary that could not be written keeps its count for the next one', async () => {
    let failedOnce = false;
    const { written, recorder } = setup((entry) => entry.type === DROPPED_TYPE && !failedOnce && (failedOnce = true));
    for (let n = 0; n < 5; n += 1) recorder.later(scope, 'identity.tenant.refused', 'tenant-resolution', {});
    await recorder.settled();
    assert.equal(recorder.failed(), 1);
    assert.equal(written.filter((entry) => entry.type === DROPPED_TYPE).reduce((sum, entry) => sum + Number(entry.data?.['count']), 0), recorder.dropped(), 'nothing of the count was lost with the failed write');
  });
});

describe('the record of an exchange setting', () => {
  it('carries a digest of the settings', async () => {
    const f = fixture();
    const digestOf = async (settings: object): Promise<unknown> => {
      await f.exchanges.configure(f.bank, { audience: 'core-api', exchanger: 'main', settings: settings as never, by: ADMIN });
      return f.ledger.last('identity.exchange.configured').data?.['settingsDigest'];
    };
    const [one, same, other] = [await digestOf({ resource: 'accounts' }), await digestOf({ resource: 'accounts' }), await digestOf({ resource: 'elsewhere' })];
    assert.match(String(one), /^sha-256:[A-Za-z0-9_-]{43}$/);
    assert.deepEqual([one === same, one === other], [true, false]);
  });
});
