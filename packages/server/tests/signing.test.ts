/** The secret of SIGNING_KEY_REF: its two forms, a change of keys at a set time, a key taken out, and a restore across a change. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ErrorCodes, PlatformError, createCryptoRegistry, createManualClock, cryptoRegistry, isoTimestamp, platformScope, tenantScope, type Clock, type SigningKeyRecord } from '@ameen/kernel';
import { SqliteStore } from '@ameen/store';
import { availableSigningAlgorithms, createTrust, verifyLedgerExport, type LedgerRecord, type LedgerSigner } from '@ameen/trust';
import { changeSigningKeys, forgetSigningKey, makeSigningKeys, parseSigningKeySet, publicSigningKeys, restoreBackup, retireSigningKey, signerFromSecret, takeBackup } from '../src/index.js';
import { RESERVED_TENANT, createPlatformLog } from '../src/platform-log.js';

const directory = mkdtempSync(join(tmpdir(), 'ameen-signing-'));
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
const START = Date.parse('2026-12-01T08:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const code = (expected: string) => (error: unknown): boolean => error instanceof PlatformError && error.code === expected;
/** As `tools/make-signing-key.mjs` prints a first key: the list every deployment has had so far. */
const firstKey = (kid = 'ledger-a'): string => JSON.stringify(makeSigningKeys(kid).map((key) => cryptoRegistry.exportPrivateKey(key)));
const kidsOf = (record: LedgerRecord): string[] => {
  const signature = record.body['signature'] as unknown as { kid?: string; signatures?: { kid: string }[] };
  return [...new Set(signature.signatures ? signature.signatures.map(({ kid }) => kid) : [String(signature.kid)])];
};
const event = (n: number, clock: Clock) => ({ type: 'test.happened', actor: { kind: 'system' as const, id: 'test' }, subject: `thing:${n}`, data: { n }, occurredAt: isoTimestamp(clock) });

async function on<T>(path: string, clock: Clock, signer: LedgerSigner, work: (trust: ReturnType<typeof createTrust>, store: SqliteStore) => Promise<T>): Promise<T> {
  const store = new SqliteStore({ path, durable: false, clock });
  try {
    await store.platform.migrate(platformScope());
    return await work(createTrust({ storage: store.storage, signer, clock, platformLog: createPlatformLog(store.storage), platformTenant: RESERVED_TENANT, checkpointEvery: 2 }), store);
  } finally {
    await store.platform.close(platformScope());
  }
}

test('the list of private keys that every deployment has had so far is read as before: its keys sign, and have no time of validity', async () => {
  const text = firstKey();
  const set = parseSigningKeySet(text);
  assert.deepEqual(set.held.map(({ key, notBefore, notAfter }) => [key.kid, notBefore, notAfter]), makeSigningKeys('x').map(() => ['ledger-a', undefined, undefined]));
  const signer = signerFromSecret(text);
  assert.ok(await signer.sign('a', '1999-01-01T00:00:00Z'));
  assert.deepEqual((await signer.publicKeys()).map((key) => Object.keys(key).sort().join()), set.held.map(() => 'alg,kid,spki'));
});

test('a signing key file that cannot be used is refused, and the refusal repeats nothing of it', () => {
  const [record] = JSON.parse(firstKey()) as { alg: string; kid: string; pkcs8: string }[];
  assert.ok(record);
  const quantum = (JSON.parse(firstKey()) as { alg: string }[]).filter(({ alg }) => alg !== 'ed25519');
  const bad: unknown[] = [
    [], 'no', { keys: [] }, { keys: [record, record] }, { keys: [{ ...record, notAfter: 'tomorrow' }] }, { keys: [{ ...record, notBefore: '2027-01-05T00:00:00Z', notAfter: '2027-01-04T00:00:00Z' }] },
    { keys: [record], earlier: [{ alg: 'ed25519', kid: 'old', spki: 'AAAA' }] }, { keys: [record], earlier: 'none' }, { keys: [{ ...record, pkcs8: 'AAAA' }] },
    ...(quantum.length > 0 ? [quantum] : []), Array.from({ length: 9 }, (_, n) => ({ ...record, kid: `k${n}` })),
  ];
  for (const value of bad) {
    assert.throws(() => parseSigningKeySet(JSON.stringify(value)), (error: unknown) => code(ErrorCodes.CREDENTIAL_MISSING)(error) && !(error as Error).message.includes(record.pkcs8.slice(0, 12)), JSON.stringify(value).slice(0, 80));
  }
});

test('a change of keys: the new key begins to sign at its time on every node that has the file, the ledger verifies across it in the platform and offline, and the public half holds nothing private', async () => {
  const clock = createManualClock(START);
  const before = firstKey();
  const changed = JSON.stringify(changeSigningKeys(before, { kid: 'ledger-b', from: START + 2 * HOUR, now: START }));
  const path = join(directory, 'change.db');
  // One node still runs with the file of before, the other has the new one already: both sign with the first key.
  await on(path, clock, signerFromSecret(before, { clock }), (trust) => trust.ledger.append(tenantScope('demo-shop'), event(1, clock)));
  const said: [string, string][] = [];
  const signer = signerFromSecret(changed, { clock, log: (_level, name, fields) => void said.push([name, JSON.stringify(fields)]) });
  assert.deepEqual(said.filter(([name]) => name === 'trust.signing_key.change_ahead').length, makeSigningKeys('x').length, 'a start says that a change lies ahead');
  await on(path, clock, signer, async (trust) => {
    const shop = tenantScope('demo-shop');
    await trust.ledger.append(shop, event(2, clock));
    clock.set(START + 2 * HOUR);
    await trust.ledger.append(shop, event(3, clock));
    await trust.ledger.append(shop, event(4, clock));
    const verified = await trust.ledger.verify(shop);
    assert.deepEqual(verified.findings, []);
    const lines: string[] = [];
    for await (const line of trust.ledger.export(shop)) lines.push(line);
    const checkpoints = lines.slice(1).map((line) => JSON.parse(line) as LedgerRecord).filter((record) => record.kind === 'checkpoint');
    assert.deepEqual([...new Set(checkpoints.flatMap(kidsOf))], ['ledger-a', 'ledger-b']);
    const open = publicSigningKeys(changed);
    assert.doesNotMatch(JSON.stringify(open), /pkcs8/);
    assert.deepEqual(open.map(({ kid, notBefore, notAfter }) => [kid, notBefore, notAfter]).filter(([, , end], index, all) => all.findIndex(([kid]) => kid === all[index]?.[0]) === index && (end ?? true)), [['ledger-b', iso(START + 2 * HOUR), undefined], ['ledger-a', undefined, iso(START + 3 * HOUR)]]);
    assert.equal(verifyLedgerExport(lines, { trustedKeys: open }).ok, true);
    // Whoever checks with the keys of before the change, which have no time and no second key, is told that a checkpoint is not signed by a key they know.
    assert.equal(verifyLedgerExport(lines, { trustedKeys: publicSigningKeys(before) }).ok, false);
  });
});

test('a change of keys refuses what would leave a ledger that does not verify: a name that is taken, a beginning in the past or before a key that is there', () => {
  const before = firstKey();
  const refused = (change: Parameters<typeof changeSigningKeys>[1], text = before) => assert.throws(() => changeSigningKeys(text, change), code(ErrorCodes.VALIDATION_FAILED));
  refused({ kid: 'ledger-a', from: START + HOUR, now: START });
  refused({ kid: 'ledger-b', from: START - 1, now: START });
  refused({ kid: 'a b', from: START + HOUR, now: START });
  const changed = JSON.stringify(changeSigningKeys(before, { kid: 'ledger-b', from: START + 2 * HOUR, now: START }));
  refused({ kid: 'ledger-c', from: START + 2 * HOUR, now: START }, changed);
  // A third key, a day later: the first one is over and gives up its private half; the second ends an hour after the third begins.
  const third = changeSigningKeys(changed, { kid: 'ledger-c', from: START + 25 * HOUR, now: START + 24 * HOUR });
  assert.deepEqual([...new Set(third.keys.map(({ kid }) => kid))], ['ledger-c', 'ledger-b']);
  assert.deepEqual([...new Set(third.earlier.map(({ kid }) => kid))], ['ledger-a']);
  assert.doesNotMatch(JSON.stringify(third.earlier), /pkcs8/);
  assert.equal(third.keys.find(({ kid }) => kid === 'ledger-b')?.notAfter, iso(START + 26 * HOUR));
});

test('a key that somebody else may hold is taken out with the time from which it is not believed: what it signed later is refused, what it signed before still verifies', async () => {
  const clock = createManualClock(START);
  const before = firstKey();
  const changed = JSON.stringify(changeSigningKeys(before, { kid: 'ledger-b', from: START + HOUR, now: START }));
  const path = join(directory, 'retire.db');
  const shop = tenantScope('demo-shop');
  await on(path, clock, signerFromSecret(changed, { clock }), async (trust) => {
    await trust.ledger.append(shop, event(1, clock));
    await trust.ledger.append(shop, event(2, clock));
    clock.set(START + 30 * 60_000);
    await trust.ledger.append(shop, event(3, clock));
    await trust.ledger.append(shop, event(4, clock));
  });
  // The first key was taken twenty minutes after the start. What it signed after that is not believed any more.
  const retired = JSON.stringify(retireSigningKey(changed, 'ledger-a', START + 20 * 60_000, START + 2 * HOUR));
  assert.doesNotMatch(JSON.stringify((JSON.parse(retired) as { earlier: unknown }).earlier), /pkcs8/);
  clock.set(START + 2 * HOUR);
  await on(path, clock, signerFromSecret(retired, { clock }), async (trust) => {
    const verified = await trust.ledger.verify(shop);
    assert.equal(verified.checkpointedThrough, 2, 'the checkpoint of before that time still signs for what it covers');
    assert.deepEqual(verified.findings.map(({ code: finding, detail }) => [finding, /ledger-a was no longer valid at 2026-12-01T08:30:00.000Z/.test(detail)]), [['checkpoint_invalid', true]]);
  });
  assert.throws(() => retireSigningKey(changed, 'ledger-z', START, START), code(ErrorCodes.VALIDATION_FAILED));
  assert.throws(() => retireSigningKey(before, 'ledger-a', START, START), code(ErrorCodes.VALIDATION_FAILED), 'the only key that can sign is not taken out');
});

const refusal = (words: RegExp) => (error: unknown): boolean => code(ErrorCodes.VALIDATION_FAILED)(error) && words.test((error as Error).message);

test('a key is not taken out while no other could sign: the tool refuses a value with a time in which nothing would be signed, names that time, and every value it does give starts a server', async () => {
  const before = firstKey();
  const changed = JSON.stringify(changeSigningKeys(before, { kid: 'ledger-b', from: START + HOUR, now: START }));
  // The order that looks natural for a stolen key: the next one is made, and the stolen one taken out at once. The next begins in an hour.
  assert.throws(() => retireSigningKey(changed, 'ledger-a', START, START), refusal(/no Ed25519 key of the file could sign from 2026-12-01T08:00:00\.000Z until 2026-12-01T09:00:00\.000Z, when the next key begins: a server would not start then, or would sign nothing\. Make the next key first/));
  assert.throws(() => retireSigningKey(changed, 'ledger-a', START - HOUR, START), refusal(/could sign from 2026-12-01T08:00:00\.000Z until 2026-12-01T09:00:00\.000Z/), 'nor with a time in the past');
  // An end that lies ahead, and before the next key begins: the same hole, half an hour long.
  assert.throws(() => retireSigningKey(changed, 'ledger-a', START + HOUR / 2, START), refusal(/could sign from 2026-12-01T08:30:00\.000Z until 2026-12-01T09:00:00\.000Z/));
  // A new key cannot begin after the last one ended either.
  const short = JSON.stringify(retireSigningKey(changed, 'ledger-b', START + 2 * HOUR, START));
  assert.throws(() => changeSigningKeys(short, { kid: 'ledger-c', from: START + 3 * HOUR, now: START }), refusal(/could sign from 2026-12-01T10:00:00\.000Z until 2026-12-01T11:00:00\.000Z, when the next key begins/));

  // An end that lies ahead and after the next key began: the key keeps its private half and signs until then.
  const planned = retireSigningKey(changed, 'ledger-a', START + 90 * 60_000, START);
  assert.deepEqual(planned.keys.filter(({ kid }) => kid === 'ledger-a').map(({ notAfter, pkcs8 }) => [notAfter, typeof pkcs8]), availableSigningAlgorithms().map(() => [iso(START + 90 * 60_000), 'string']));
  assert.deepEqual(planned.earlier, []);
  const clock = createManualClock(START);
  assert.match(JSON.stringify(await signerFromSecret(JSON.stringify(planned), { clock }).sign('a statement')), /"kid":"ledger-a"/);
  // Once the next key signs, the first is taken out with the time from which it is not believed, and loses its private half.
  const now = START + HOUR + 1;
  const out = retireSigningKey(changed, 'ledger-a', START + 20 * 60_000, now);
  assert.deepEqual([[...new Set(out.keys.map(({ kid }) => kid))], [...new Set(out.earlier.map(({ kid }) => kid))], /pkcs8/.test(JSON.stringify(out.earlier))], [['ledger-b'], ['ledger-a'], false]);
  clock.set(now);
  assert.match(JSON.stringify(await signerFromSecret(JSON.stringify(out), { clock }).sign('a statement')), /"kid":"ledger-b"/);
});

test('a start says when a time lies ahead in which no key of the file signs', () => {
  const [first, second] = [JSON.parse(firstKey('ledger-a')) as object[], JSON.parse(firstKey('ledger-b')) as object[]];
  // Written by hand: the first key ends half an hour before the second begins.
  const holed = JSON.stringify({ keys: [...second.map((key) => ({ ...key, notBefore: iso(START + HOUR) })), ...first.map((key) => ({ ...key, notAfter: iso(START + HOUR / 2) }))], earlier: [] });
  const said: [string, string, Record<string, string>][] = [];
  signerFromSecret(holed, { clock: createManualClock(START), log: (level, event, fields) => void said.push([level, event, { ...fields }]) });
  const gap = said.find(([, event]) => event === 'trust.signing_key.gap');
  assert.deepEqual([gap?.[0], gap?.[2]['from'], gap?.[2]['until']], ['warn', iso(START + HOUR / 2), iso(START + HOUR)]);
  // A file whose keys follow each other says nothing of the kind.
  const sound = JSON.stringify(changeSigningKeys(firstKey(), { kid: 'ledger-b', from: START + HOUR, now: START }));
  said.length = 0;
  signerFromSecret(sound, { clock: createManualClock(START), log: (level, event, fields) => void said.push([level, event, { ...fields }]) });
  assert.deepEqual(said.filter(([, event]) => event === 'trust.signing_key.gap'), []);
});

test('an earlier key of which nothing is kept is left out of the value, and what it signed no longer verifies with it; a key that can sign is not forgotten', async () => {
  const clock = createManualClock(START);
  const before = firstKey();
  const path = join(directory, 'forget.db');
  const shop = tenantScope('demo-shop');
  let lines: string[] = [];
  await on(path, clock, signerFromSecret(before, { clock }), async (trust) => {
    await trust.ledger.append(shop, event(1, clock));
    await trust.ledger.append(shop, event(2, clock));
    for await (const line of trust.ledger.export(shop)) lines.push(line);
  });
  const changed = JSON.stringify(changeSigningKeys(before, { kid: 'ledger-b', from: START + HOUR, now: START }));
  assert.throws(() => forgetSigningKey(changed, 'ledger-a', START), refusal(/the key ledger-a can still sign; take it out first/));
  assert.throws(() => forgetSigningKey(changed, 'ledger-z', START), refusal(/there is no earlier key ledger-z/));
  // A day later the first key is over; the next change moves it to the earlier ones.
  const later = JSON.stringify(changeSigningKeys(changed, { kid: 'ledger-c', from: START + 25 * HOUR, now: START + 24 * HOUR }));
  assert.equal(verifyLedgerExport(lines, { trustedKeys: publicSigningKeys(later) }).ok, true);
  const forgotten = forgetSigningKey(later, 'ledger-a', START + 24 * HOUR);
  assert.deepEqual([forgotten.earlier.length, [...new Set(forgotten.keys.map(({ kid }) => kid))]], [0, ['ledger-c', 'ledger-b']]);
  assert.ok(JSON.stringify(forgotten).length < later.length - 1000, 'the value is shorter by the key');
  assert.equal(verifyLedgerExport(lines, { trustedKeys: publicSigningKeys(JSON.stringify(forgotten)) }).ok, false);
  lines = [];
});

test('a start with a file in which no key is valid is refused and names the time; one whose last key has an end says so', () => {
  const clock = createManualClock(START + 5 * HOUR);
  const [record] = (JSON.parse(firstKey()) as { alg: string }[]).filter(({ alg }) => alg === 'ed25519');
  const ended = JSON.stringify({ keys: [{ ...record, notAfter: iso(START) }] });
  assert.throws(() => signerFromSecret(ended, { clock }), (error: unknown) => code(ErrorCodes.CREDENTIAL_MISSING)(error) && /no Ed25519 signing key is valid at 2026-12-01T13:00:00.000Z/.test((error as Error).message));
  const said: string[] = [];
  signerFromSecret(JSON.stringify({ keys: [{ ...record, notAfter: iso(START + 9 * HOUR) }] }), { clock, log: (level, name, fields) => void said.push(`${level} ${name} ${fields['notAfter']}`) });
  assert.deepEqual(said, [`warn trust.signing_key.ends ${iso(START + 9 * HOUR)}`]);
});

test('a runtime without ML-DSA-65 leaves such a key of the file out, says so, and signs with Ed25519 alone with a notice', async () => {
  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return;
  const lacking = createCryptoRegistry({ disabled: ['ml-dsa-65'] });
  const said: string[] = [];
  const signer = signerFromSecret(firstKey(), { crypto: lacking, log: (level, name, fields) => void said.push(`${level} ${name} ${fields['key'] ?? fields['reason']}`) });
  assert.equal((await signer.sign('a')).alg, 'ed25519');
  await signer.sign('b');
  assert.deepEqual(said, ['warn trust.signing_key.skipped ledger-a (ml-dsa-65)', 'warn trust.signing_key.classical_only classical_only.runtime']);
});

test('a backup whose ledgers were signed by an earlier key is restored with the file of today, and refused with a file that no longer names that key', async () => {
  const clock = createManualClock(START);
  const before = firstKey();
  const live = join(directory, 'live.db');
  const KEY = cryptoRegistry.randomBytes(32);
  await on(live, clock, signerFromSecret(before, { clock }), async (trust, store) => {
    const now = isoTimestamp(clock);
    const scope = tenantScope('demo-shop');
    await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: 'demo-shop', mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { piiPolicy: 'mask', retentionDays: 30 }, createdAt: now, updatedAt: now } as never);
    for (let n = 0; n < 4; n += 1) await trust.ledger.append(scope, event(n, clock));
    await trust.ledger.appendPlatform(platformScope(), event(0, clock));
  });
  const { file } = await takeBackup({ from: { kind: 'sqlite', path: live }, key: KEY, directory });
  const changed = JSON.stringify(changeSigningKeys(before, { kid: 'ledger-b', from: START + HOUR, now: START }));
  const later = JSON.stringify(changeSigningKeys(changed, { kid: 'ledger-c', from: START + 49 * HOUR, now: START + 48 * HOUR }));
  assert.deepEqual((JSON.parse(later) as { earlier: SigningKeyRecord[] }).earlier.map(({ kid }) => kid).filter((kid, index, all) => all.indexOf(kid) === index), ['ledger-a']);
  const done = await restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: join(directory, 'restored.db') }, signer: signerFromSecret(later) });
  assert.deepEqual([done.damage, done.ledgers.map(({ ledger, records }) => [ledger, records > 0])], [[], [['platform', true], ['tenant/demo-shop', true]]]);
  const forgotten = JSON.stringify({ ...(JSON.parse(later) as object), earlier: [] });
  await assert.rejects(restoreBackup({ file, key: KEY, into: { kind: 'sqlite', path: join(directory, 'refused.db') }, signer: signerFromSecret(forgotten) }), (error: unknown) => code(ErrorCodes.INTEGRITY_FAILED)(error) && /checkpoint_invalid/.test((error as Error).message));
});
