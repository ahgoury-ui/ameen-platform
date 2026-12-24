/**
 * Review round 2. Nobody reaches a permission they do not hold through an issuer's role map or
 * keys, or through a subject that answers to nobody; an issuer's place is given back; a key made
 * with a key ends with it; and the records of refusals keep their time and their count.
 */
import { createManualClock, tenantScope, type AuditEntry, type Principal, type TenantScope } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ISSUER_SLOTS } from '../src/issuers.js';
import { DROPPED_TYPE, createRecorder } from '../src/recorder.js';
import { ADMIN, AUDIENCE, BANK, DAY_MS, HOTEL, OPERATOR, START, adminOf, fixture, operatorOf, rejectsWith, secret, staffOf, testIssuer, type Fixture } from './fakes.js';

const staffKeys = testIssuer('staff-1');
const serviceKeys = testIssuer('svc-1');
const STAFF_ISSUER = 'https://staff.demo-bank.example';
const SERVICE_ISSUER = 'https://services.demo-bank.example';
const staffConfig = (more: object = {}) => ({ issuer: STAFF_ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [staffKeys.jwk] }, subjectKind: 'staff', roleClaim: 'groups', roleMap: { 'sec-team': 'security' }, ...more });
const bearer = (token: string) => ({ kind: 'bearer' as const, token: secret(token) });
const sam = { kind: 'staff', id: 'staff-sam' } as const;

/** A bank with a staff issuer and a service issuer, entered by the operator. Sam signs in with the group that maps to `security`. */
async function bank(): Promise<Fixture & { signInSam(): Promise<Principal> }> {
  const f = fixture();
  await f.issuers.put(f.bank, staffConfig(), OPERATOR);
  await f.issuers.put(f.bank, { issuer: SERVICE_ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [serviceKeys.jwk] }, subjectKind: 'service' }, OPERATOR);
  const signInSam = (): Promise<Principal> => f.authenticate(f.bank, bearer(staffKeys.mint({ iss: STAFF_ISSUER, sub: 'staff-sam', groups: ['sec-team'], jti: String(f.ledger.entries.length) })));
  return { ...f, signInSam };
}

async function stillOnlySecurity(f: Awaited<ReturnType<typeof bank>>): Promise<void> {
  const again = await f.signInSam();
  assert.deepEqual(again.roles, ['security'], 'a new sign-in brings what it brought before');
  for (const permission of ['policy.approve', 'policy.propose', 'tenant.manage']) await rejectsWith(f.authorize(f.bank, again, permission), 'forbidden', 'permission_missing', permission);
}

describe('no way to a role through the issuer', () => {
  it('whoever holds identity.manage cannot map their own group to an administrator, nor change the keys, the claim or the kind', async () => {
    const f = await bank();
    const who = await f.signInSam();
    await f.authorize(f.bank, who, 'identity.manage');
    const own = testIssuer('mine');
    const changes: [string, object][] = [
      ['the role map', { roleMap: { 'sec-team': 'tenant_admin' } }],
      ['a second mapping', { roleMap: { 'sec-team': 'security', everyone: 'tenant_admin' } }],
      ['the keys', { jwks: { keys: [own.jwk] } }],
      ['a key added', { jwks: { keys: [staffKeys.jwk, own.jwk] } }],
      ['keys from an address', { jwks: undefined, jwksUri: 'https://sam.example/keys' }],
      ['the role claim', { roleClaim: 'roles' }],
      ['the kind of subject', { subjectKind: 'external_agent' }],
      ['the audiences', { audiences: [AUDIENCE, 'other'] }],
      ['the step-up classes', { stepUpAcr: ['password'] }],
    ];
    for (const [name, change] of changes) {
      const config = Object.fromEntries(Object.entries(staffConfig(change)).filter(([, value]) => value !== undefined));
      await rejectsWith(f.issuers.put(f.bank, config, who), 'forbidden', 'permission_missing', name);
    }
    assert.deepEqual((await f.issuers.list(f.bank)).find((config) => config.issuer === STAFF_ISSUER)?.roleMap, { 'sec-team': 'security' });
    await stillOnlySecurity(f);
    // A token signed with the key that was never accepted signs nobody in.
    await rejectsWith(f.authenticate(f.bank, bearer(own.mint({ iss: STAFF_ISSUER, sub: 'staff-alice', groups: ['sec-team'] }, { kid: 'mine' }))), 'unauthenticated');
  });

  it('the ledger entry of an issuer says which keys and which role map it was given', async () => {
    const f = fixture();
    const digests = async (more: object): Promise<unknown[]> => {
      await f.issuers.put(f.bank, staffConfig(more), OPERATOR);
      const { data } = f.ledger.last('identity.issuer.configured');
      for (const name of ['keysDigest', 'roleMapDigest', 'configDigest']) assert.match(String(data?.[name]), /^sha-256:[A-Za-z0-9_-]{43}$/, name);
      return [data?.['keysDigest'], data?.['roleMapDigest'], data?.['roleClaim'], data?.['roleMapSize']];
    };
    const first = await digests({});
    const mapped = await digests({ roleMap: { 'sec-team': 'tenant_admin' } });
    const rekeyed = await digests({ jwks: { keys: [testIssuer('other').jwk] } });
    assert.deepEqual([mapped[0] === first[0], mapped[1] === first[1]], [true, false], 'a changed role map shows, the keys are the same');
    assert.deepEqual([rekeyed[0] === first[0], rekeyed[1] === first[1]], [false, true], 'changed keys show, the role map is the same');
    assert.deepEqual([first[2], first[3]], ['groups', 1]);
  });
});

describe('no way to a role through a subject that answers to nobody', () => {
  it('nobody assigns a role that carries a permission they lack, to a service or to anyone', async () => {
    const f = await bank();
    const who = await f.signInSam();
    const robot = { kind: 'service', id: 'robot-1' } as const;
    for (const subject of [robot, { kind: 'staff', id: 'staff-friend' } as const]) {
      for (const roles of [['tenant_admin'], ['risk'], ['security', 'auditor']]) await rejectsWith(f.roles.assign(f.bank, { subject, roles, by: who }), 'forbidden', 'grant_exceeds_own', `${subject.kind} ${roles.join()}`);
      assert.equal(await f.roles.assignment(f.bank, subject), undefined);
    }
    assert.deepEqual(f.ledger.last('identity.access.denied').data, { reason: 'grant_exceeds_own', roles: ['security', 'auditor'], scopes: [] });
    assert.deepEqual((await f.roles.assign(f.bank, { subject: robot, roles: ['security'], by: who })).roles, ['security'], 'what they hold, they may give');
  });

  it('a service nobody answers for assigns no roles at all, so it cannot hand a role back to whoever set it up', async () => {
    const f = await bank();
    const who = await f.signInSam();
    await f.roles.assign(f.bank, { subject: { kind: 'service', id: 'robot-1' }, roles: ['security'], by: who });
    const robot = await f.authenticate(f.bank, bearer(serviceKeys.mint({ iss: SERVICE_ISSUER, sub: 'robot-1' }, { kid: 'svc-1' })));
    assert.deepEqual([robot.kind, robot.roles, robot.responsible], ['service', ['security'], undefined]);
    await f.authorize(f.bank, robot, 'roles.manage');
    for (const roles of [['tenant_admin'], ['security'], []]) await rejectsWith(f.roles.assign(f.bank, { subject: sam, roles, by: robot }), 'forbidden', 'no_person', roles.join());
    await rejectsWith(f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-other' }, roles: ['security'], by: robot }), 'forbidden', 'no_person');
    // Nor through a key the service issues: it answers to nobody either.
    const key = await f.authenticate(f.bank, { kind: 'api_key', key: (await f.apiKeys.issue(f.bank, { name: 'of the robot', roles: ['security'], by: robot })).key });
    assert.equal(key.responsible, undefined);
    await rejectsWith(f.roles.assign(f.bank, { subject: sam, roles: ['security'], by: key }), 'forbidden', 'no_person');
    // An agent acting for a customer is not a person who gives roles.
    await rejectsWith(f.roles.assign(f.bank, { subject: sam, roles: [], by: staffOf(BANK, 'k', ['security'], { kind: 'service', responsible: { kind: 'customer', id: 'cust-7' } }) }), 'forbidden', 'no_person');
    assert.equal(await f.roles.assignment(f.bank, sam), undefined);
    await stillOnlySecurity(f);
  });

  it('the role that manages keys can issue an ordinary service key', async () => {
    const f = await bank();
    const issued = await f.apiKeys.issue(f.bank, { name: 'website', roles: ['service'], by: await f.signInSam() });
    assert.deepEqual(issued.info.roles, ['service']);
    await f.authorize(f.bank, await f.authenticate(f.bank, { kind: 'api_key', key: issued.key }), 'chat.use');
  });
});

describe('an issuer\'s place', () => {
  const config = (name: string, subjectKind = 'staff') => ({ issuer: name, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [staffKeys.jwk] }, subjectKind });

  it('is given back when the issuer could not be added', async () => {
    const f = fixture();
    await f.issuers.put(f.hotel, config('https://taken.example', 'customer'), operatorOf(HOTEL));
    await rejectsWith(f.issuers.put(f.bank, config('https://taken.example'), OPERATOR), 'conflict');
    assert.deepEqual(await f.issuers.list(f.bank), []);
    assert.equal(await f.storage.kv.get(f.bank, ISSUER_SLOTS, 'staff'), undefined, 'the place was given back at once, not left for a later call to find');
    assert.equal((await f.issuers.put(f.bank, config('https://ours.example'), OPERATOR)).issuer, 'https://ours.example', 'the place is free for the next issuer of that kind');
    f.storage.failing = (call) => call === `set ${BANK} identity.issuers`;
    await rejectsWith(f.issuers.put(f.bank, config('https://svc.example', 'service'), OPERATOR), 'unavailable');
    f.storage.failing = undefined;
    assert.equal((await f.issuers.put(f.bank, config('https://svc-2.example', 'service'), OPERATOR)).subjectKind, 'service');
  });

  it('left behind by a crash is healed by the next addition, and by remove', async () => {
    const f = fixture();
    // What a process that stopped between taking the place and writing the issuer leaves behind.
    await f.storage.kv.set(f.bank, ISSUER_SLOTS, 'staff', { issuer: 'a-key-of-an-issuer-that-never-came-to-be' });
    assert.equal((await f.issuers.put(f.bank, config('https://ours.example'), OPERATOR)).issuer, 'https://ours.example');
    await rejectsWith(f.issuers.put(f.bank, config('https://second.example'), OPERATOR), 'conflict', undefined, 'a place that is really taken stays taken');

    const g = fixture();
    g.storage.failing = (call) => call === `set ${BANK} identity.issuers` || call === `delete ${BANK} identity.issuer-slots`;
    await rejectsWith(g.issuers.put(g.bank, config('https://stuck.example'), OPERATOR), 'unavailable');
    g.storage.failing = undefined;
    assert.equal(await g.issuers.remove(g.bank, 'https://stuck.example', ADMIN), false, 'there is no issuer to remove');
    assert.equal(await g.storage.kv.get(g.bank, ISSUER_SLOTS, 'staff'), undefined, 'but its place was given back');
  });
});

describe('a key made with a key', () => {
  const signIn = (f: Fixture, issued: { key: Principal['subjectToken'] }): Promise<Principal> => f.authenticate(f.bank, { kind: 'api_key', key: issued.key as never });

  it('never outlives the key it was made with', async () => {
    const f = fixture();
    const short = await signIn(f, await f.apiKeys.issue(f.bank, { name: 'short', roles: ['security'], expiresInDays: 2, by: ADMIN }));
    const end = new Date(START + 2 * DAY_MS).toISOString();
    assert.equal((await f.apiKeys.issue(f.bank, { name: 'for ever?', roles: ['security'], by: short })).info.expiresAt, end);
    assert.equal((await f.apiKeys.issue(f.bank, { name: 'longer?', roles: ['security'], expiresInDays: 90, by: short })).info.expiresAt, end);
    assert.equal((await f.apiKeys.issue(f.bank, { name: 'shorter', roles: ['security'], expiresInDays: 1, by: short })).info.expiresAt, new Date(START + DAY_MS).toISOString());
    const endless = await signIn(f, await f.apiKeys.issue(f.bank, { name: 'endless', roles: ['security'], by: ADMIN }));
    assert.equal((await f.apiKeys.issue(f.bank, { name: 'child', by: endless })).info.expiresAt, undefined);
    // A person's sign-in ends in minutes; that is not the end of the keys they issue.
    assert.equal((await f.apiKeys.issue(f.bank, { name: 'by a person', by: { ...ADMIN, expiresAt: new Date(START + 600_000).toISOString() } })).info.expiresAt, undefined);
  });

  it('is revoked with the key it was made with, through every step', async () => {
    const f = fixture();
    const first = await f.apiKeys.issue(f.bank, { name: 'first', roles: ['security'], by: ADMIN });
    const second = await f.apiKeys.issue(f.bank, { name: 'second', roles: ['security'], by: await signIn(f, first) });
    const third = await f.apiKeys.issue(f.bank, { name: 'third', roles: ['security'], by: await signIn(f, second) });
    const other = await f.apiKeys.issue(f.bank, { name: 'by the person', roles: ['security'], by: ADMIN });
    await f.apiKeys.revoke(f.bank, first.info.id, ADMIN);
    for (const key of [first, second, third]) await rejectsWith(signIn(f, key), 'unauthenticated', 'key_revoked');
    assert.ok(await signIn(f, other), 'a key the person issued themselves stays');
    assert.equal(f.ledger.types().filter((type) => type === 'identity.api_key.revoked').length, 3);
    assert.deepEqual((await f.apiKeys.get(f.bank, third.info.id))?.revokedBy, { kind: 'staff', id: 'staff-admin' });
    await rejectsWith(f.apiKeys.revoke(f.hotel, first.info.id, adminOf(HOTEL)), 'not_found');
  });
});

describe('the records of refusals', () => {
  type Written = { tenant: string; entry: AuditEntry };
  const bankScope: TenantScope = tenantScope(BANK);
  const turns = async (count = 20): Promise<void> => {
    for (let n = 0; n < count; n += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  function setup(options: { maxWaiting?: number; fail?: (entry: AuditEntry) => boolean; hang?: (entry: AuditEntry) => boolean } = {}) {
    const clock = createManualClock(START);
    const written: Written[] = [];
    const timers: { ms: number; fire: () => void }[] = [];
    let writing = 0;
    let most = 0;
    const recorder = createRecorder({
      clock,
      wait: (ms) => new Promise((resolve) => void timers.push({ ms, fire: resolve })),
      ...(options.maxWaiting === undefined ? {} : { maxWaiting: options.maxWaiting }),
      write: async (scope, entry) => {
        most = Math.max(most, (writing += 1));
        try {
          await new Promise((resolve) => setImmediate(resolve));
          if (options.hang?.(entry)) await new Promise(() => undefined);
          if (options.fail?.(entry)) throw new Error('ledger down');
          written.push({ tenant: scope === undefined ? 'platform' : BANK, entry });
        } finally {
          writing -= 1;
        }
      },
    });
    return { clock, written, timers, recorder, most: () => most };
  }

  it('carry the time of the refusal, not of the write, and are written one at a time', async () => {
    const { clock, written, recorder, most } = setup();
    recorder.later(bankScope, 'identity.tenant.refused', 'tenant-resolution', { n: 1 });
    clock.advance(5000);
    recorder.later(undefined, 'identity.tenant.refused', 'tenant-resolution', { n: 2 });
    clock.advance(60_000);
    assert.equal(await recorder.settled(), true);
    assert.deepEqual(written.map(({ tenant, entry }) => [tenant, entry.occurredAt]), [[BANK, new Date(START).toISOString()], ['platform', new Date(START + 5000).toISOString()]]);
    for (let n = 0; n < 30; n += 1) recorder.later(bankScope, 'identity.tenant.refused', 'tenant-resolution', { n });
    await recorder.settled();
    assert.deepEqual([written.length, most()], [32, 1], 'a tenant\'s own acts wait behind one refusal record at most');
  });

  it('that are dropped leave one entry with their number and period, per tenant, as soon as there is room', async () => {
    const { clock, written, recorder } = setup({ maxWaiting: 3 });
    for (let n = 0; n < 10; n += 1) {
      recorder.later(n % 2 === 0 ? bankScope : undefined, 'identity.tenant.refused', 'tenant-resolution', { n });
      clock.advance(1000);
    }
    assert.equal(recorder.dropped(), 7);
    await recorder.settled();
    // Review round 3: a summary comes at once, between the records, not when the line is empty (this expected both summaries last before).
    assert.deepEqual(written.map(({ entry }) => entry.type), [DROPPED_TYPE, 'identity.tenant.refused', 'identity.tenant.refused', 'identity.tenant.refused', DROPPED_TYPE]);
    const summaries = written.filter(({ entry }) => entry.type === DROPPED_TYPE).map(({ tenant, entry }) => [tenant, entry.data]);
    const at = (seconds: number): string => new Date(START + seconds * 1000).toISOString();
    assert.deepEqual(summaries, [['platform', { count: 4, from: at(3), to: at(9), reason: 'too_many_waiting' }], [BANK, { count: 3, from: at(4), to: at(8), reason: 'too_many_waiting' }]]);
    recorder.later(bankScope, 'identity.tenant.refused', 'tenant-resolution', {});
    await recorder.settled();
    assert.deepEqual([written.length, recorder.dropped(), recorder.failed()], [6, 7, 0], 'the count is told once');
  });

  it('whose write fails are counted', async () => {
    const { written, recorder } = setup({ fail: (entry) => entry.data?.['n'] === 1 });
    for (let n = 0; n < 3; n += 1) recorder.later(bankScope, 'identity.tenant.refused', 'tenant-resolution', { n });
    await recorder.settled();
    assert.deepEqual([written.length, recorder.failed(), recorder.dropped()], [2, 1, 0]);
  });

  it('a write that never ends is given up when its time is up, and settled has a limit of its own', async () => {
    const { written, timers, recorder } = setup({ hang: (entry) => entry.data?.['n'] === 0 });
    for (let n = 0; n < 2; n += 1) recorder.later(bankScope, 'identity.tenant.refused', 'tenant-resolution', { n });
    await turns();
    assert.deepEqual([written.length, timers.map((timer) => timer.ms)], [0, [30_000]], 'the first write hangs, under its limit');
    const waiting = recorder.settled(5000);
    await turns();
    assert.equal(timers.at(-1)?.ms, 5000);
    timers.at(-1)?.fire();
    assert.equal(await waiting, false, 'settled says that not everything was written, and returns');
    timers[0]?.fire();
    await turns();
    assert.deepEqual([written.length, recorder.failed()], [1, 1], 'the line moves on past the write that was given up');
  });

  it('through the module: a refused resolution is recorded with the time it was refused at', async () => {
    const f = fixture();
    await rejectsWith(f.resolveTenant({ credential: { kind: 'api_key', key: secret('junk') } }), 'unauthenticated');
    f.clock.advance(90_000);
    assert.equal(await f.settled(), true);
    assert.equal(f.ledger.last('identity.tenant.refused').occurredAt, new Date(START).toISOString());
    assert.deepEqual([f.droppedRecords(), f.failedRecords()], [0, 0]);
  });
});
