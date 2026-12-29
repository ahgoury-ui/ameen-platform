/**
 * The time a signature is held against is the time it was made at, which it names and which is
 * signed with it: never the time of the event it is about. What was signed before signatures named
 * one is held against the time of its statement, kind by kind. See decision 0118.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ErrorCodes,
  PlatformError,
  createLocalSigningService,
  createManualClock,
  cryptoRegistry,
  isPlatformError,
  type HeldSigningKey,
  type PublicKeyRecord,
  type SigningKey,
  type SigningKeyRecord,
} from '@ameen/kernel';
import { checkSignature, createLocalSigner, createServiceSigner, importVerifyKeys, timedMessage, verifyChain, verifyLedgerExport, type LedgerSignature, type LedgerSigner } from '../src/index.js';
import { recoveryAt } from '../src/recovery-record.js';
import { tenantTarget } from '../src/targets.js';
import { DAY, START, appendEntries, entry, executedReceipt, exportText, fixture, rejectsWith, signingKeys, type Fixture } from './helpers.js';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const decided = { reason: 'the tenant was erased and is made again', approvedBy: ['platform:op-1', 'platform:op-2'] };
const publicOf = (keys: readonly SigningKey[]): PublicKeyRecord[] => keys.map((key) => cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)));
const timed = (keys: readonly SigningKey[], times: { notBefore?: string; notAfter?: string }): SigningKeyRecord[] => publicOf(keys).map((key) => ({ ...key, ...times }) as SigningKeyRecord);
const told = (findings: readonly { code: string; sequence?: number; detail: string }[]): string => findings.map(({ code, sequence, detail }) => `${code}@${sequence}: ${detail}`).join('\n');
const codes = (findings: readonly { code: string }[]): string[] => [...new Set(findings.map(({ code }) => code))].sort();

/** A signer as all were before signatures named their time: the keys sign the message alone. */
function signerOfBefore(keys: readonly SigningKey[]): LedgerSigner {
  const service = createLocalSigningService(keys.map((key) => ({ key })));
  return { sign: (message) => service.sign(keys.map(({ alg, kid }) => ({ alg, kid })), message), publicKeys: async () => publicOf(keys) };
}

/** A ledger with one statement of every kind, all made at about START + 40 days: a receipt, a purge with its checkpoint, and beside it a ledger that began again. */
async function everyKind(signer: LedgerSigner, clock = createManualClock(START)): Promise<{ f: Fixture; at: number }> {
  const f = await fixture({ signer, clock, checkpointEvery: 0 });
  await appendEntries(f, f.shop, 3);
  clock.advance(40 * DAY);
  await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
  assert.deepEqual(await f.ledger.purge(f.shop, { before: iso(START + DAY) }), { removed: 3, through: 3 });
  await f.ledger.begin(f.hotel, decided);
  return { f, at: clock.now() };
}

async function findingsOf(f: Fixture, trustedKeys: readonly PublicKeyRecord[]): Promise<{ stored: string[]; text: string; header: string[] }> {
  const [shop, hotel] = [await f.ledger.verify(f.shop, { trustedKeys }), await f.ledger.verify(f.hotel, { trustedKeys })];
  const offline = verifyLedgerExport(await exportText(f, f.shop), { trustedKeys });
  return { stored: codes([...shop.findings, ...hotel.findings]), text: told([...shop.findings, ...hotel.findings]), header: codes(offline.findings).filter((code) => code === 'manifest_invalid') };
}

test('what was signed before signatures named their time: each kind of statement is held against the time it states, inside the time of its key and outside it', async () => {
  const keys = signingKeys('ledger-a');
  const { f, at } = await everyKind(signerOfBefore(keys));
  const kinds = (await f.ledger.read(f.shop)).records.map(({ kind }) => kind);
  assert.deepEqual(kinds, ['receipt', 'purge', 'checkpoint']);
  assert.deepEqual((await f.ledger.read(f.hotel)).records.map(({ kind }) => kind), ['recovery', 'checkpoint']);
  // Keys without a time, as every deployment had them, and keys whose time holds every statement: nothing is found.
  for (const times of [{}, { notBefore: iso(START), notAfter: iso(at + HOUR) }]) {
    assert.deepEqual(await findingsOf(f, timed(keys, times)), { stored: [], text: '', header: [] }, JSON.stringify(times));
  }
  // The receipt says it was recorded at START, and its key is valid from then: a later beginning refuses it alone.
  const late = await findingsOf(f, timed(keys, { notBefore: iso(START + DAY) }));
  assert.deepEqual(late.stored, ['receipt_invalid'], late.text);
  assert.match(late.text, /receipt_invalid@4: receipt: signature_invalid: the ed25519 key ledger-a was not yet valid at 2026-12-24T08:00:00.000Z/);
  // A key that ended before the others were made vouches for none of them, each under its own name.
  const ended = await findingsOf(f, timed(keys, { notAfter: iso(at - HOUR) }));
  assert.deepEqual([ended.stored, ended.header], [['checkpoint_invalid', 'purge_invalid', 'recovery_invalid', 'unauthorised_gap'], ['manifest_invalid']], ended.text);
  assert.match(ended.text, /purge_invalid@5: purge: signature_invalid: the ed25519 key ledger-a was no longer valid at 2027-02-02T08:00:00.000Z/);
  assert.match(ended.text, /recovery_invalid@1: recovery: signature_invalid: the ed25519 key ledger-a was no longer valid at 2027-02-02T08:00:00.000Z/);
  // The same receipt, read by its id on a node whose signer gives these keys: held against the time it was recorded at too.
  const reader = (times: { notBefore?: string; notAfter?: string }) => fixture({ signer: { ...signerOfBefore(keys), publicKeys: async () => timed(keys, times) }, storage: f.storage, clock: f.clock, checkpointEvery: 0 });
  const inside = await reader({ notBefore: iso(START), notAfter: iso(START + HOUR) });
  assert.equal((await inside.ledger.getReceipt(inside.shop, 'r-1'))?.id, 'r-1');
  const after = await reader({ notBefore: iso(START + DAY) });
  await rejectsWith(after.ledger.getReceipt(after.shop, 'r-1'), 'integrity_failed');
});

test('what is signed now: each kind of statement is held against the time its signature names, whatever time the statement gives', async () => {
  const keys = signingKeys('ledger-a');
  const clock = createManualClock(START);
  const { f, at } = await everyKind(createLocalSigner(keys, { clock }), clock);
  for (const record of [...(await f.ledger.read(f.shop)).records, ...(await f.ledger.read(f.hotel)).records]) {
    assert.equal((record.body['signature'] as { signedAt?: string }).signedAt, iso(at), `${record.kind} names the time it was signed at`);
  }
  // The receipt is of an event at START and was signed forty days later: a key that began in between vouches for it.
  assert.deepEqual(await findingsOf(f, timed(keys, { notBefore: iso(START + DAY), notAfter: iso(at + 1) })), { stored: [], text: '', header: [] });
  const ended = await findingsOf(f, timed(keys, { notAfter: iso(at) }));
  assert.deepEqual([ended.stored, ended.header], [['checkpoint_invalid', 'purge_invalid', 'receipt_invalid', 'recovery_invalid', 'unauthorised_gap'], ['manifest_invalid']], ended.text);
  assert.match(ended.text, /receipt_invalid@4: receipt: signature_invalid: the ed25519 key ledger-a was no longer valid at 2027-02-02T08:00:00.000Z, the time its signature is held against/);
});

test('the time of a key ends at its last moment and begins at its first: a signature made in the very millisecond of the end is refused, the one before it is taken', async () => {
  const keys = signingKeys('ledger-a');
  const clock = createManualClock(START);
  const signer = createLocalSigner(keys, { clock });
  const [from, until] = [START - HOUR, START + HOUR];
  const trusted = importVerifyKeys(cryptoRegistry, timed(keys, { notBefore: iso(from), notAfter: iso(until) }));
  const check = (signature: LedgerSignature, at?: unknown): readonly string[] => checkSignature(signature, 'a statement', trusted, { require: ['ed25519'], crypto: cryptoRegistry, at });
  const invalid = (words: RegExp) => (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.SIGNATURE_INVALID && words.test(error.message);
  const signedAt = async (moment: number): Promise<LedgerSignature> => {
    clock.set(moment);
    return signer.sign('a statement');
  };
  assert.deepEqual(check(await signedAt(from)), []);
  assert.deepEqual(check(await signedAt(until - 1)), []);
  const [atEnd, tooEarly] = [await signedAt(until), await signedAt(from - 1)];
  assert.throws(() => check(atEnd), invalid(/was no longer valid at/));
  assert.throws(() => check(tooEarly), invalid(/was not yet valid at/));
  // The same for what names no time of its own, by the time of its statement.
  const before = await signerOfBefore(keys).sign('a statement');
  assert.deepEqual(check(before, iso(until - 1)), []);
  assert.deepEqual(check(before, iso(from)), []);
  assert.throws(() => check(before, iso(until)), invalid(/was no longer valid at/));
  assert.throws(() => check(before, iso(from - 1)), invalid(/was not yet valid at/));
});

test('a time that cannot be read is no time: a signature that names one is refused under any key, and a statement without one is refused under a key that has a time', async () => {
  const keys = signingKeys('ledger-a');
  const [open, bounded] = [importVerifyKeys(cryptoRegistry, publicOf(keys)), importVerifyKeys(cryptoRegistry, timed(keys, { notAfter: iso(START + DAY) }))];
  const check = (signature: LedgerSignature, trusted: typeof open, at?: unknown): readonly string[] => checkSignature(signature, 'a statement', trusted, { require: ['ed25519'], crypto: cryptoRegistry, at });
  const invalid = (words: RegExp) => (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.SIGNATURE_INVALID && words.test(error.message);
  const service = createLocalSigningService(keys.map((key) => ({ key })));
  const names = keys.map(({ alg, kid }) => ({ alg, kid }));
  // Somebody with the key signs a time no verifier can read: it is not passed over in favour of the statement's.
  for (const text of ['yesterday', '2026-12-24', '2026-12-24T08:00:00+04:00', '']) {
    const signature = { ...(await service.sign(names, timedMessage(text, 'a statement'))), signedAt: text } as LedgerSignature;
    assert.throws(() => check(signature, open, iso(START)), invalid(/names a time of signing that cannot be read/), text);
    assert.throws(() => check(signature, bounded, iso(START)), invalid(/names a time of signing that cannot be read/), text);
  }
  const taken = { ...(await service.sign(names, 'a statement')), signedAt: 7 } as unknown as LedgerSignature;
  assert.throws(() => check(taken, open, iso(START)), invalid(/cannot be read/));
  // The time of signing is signed: one that was changed afterwards leaves no valid signature.
  const genuine = await createLocalSigner(keys, { clock: createManualClock(START + 2 * DAY) }).sign('a statement');
  assert.throws(() => check(genuine, bounded), invalid(/was no longer valid/));
  assert.throws(() => check({ ...genuine, signedAt: iso(START) }, bounded), invalid(/does not match|not valid|invalid/));
  // Without a time of its own, and with a statement that gives none that can be read.
  const before = await signerOfBefore(keys).sign('a statement');
  for (const at of [undefined, 'soon', 12, null]) {
    assert.deepEqual(check(before, open, at), [], 'a key without a time needs none');
    assert.throws(() => check(before, bounded, at), invalid(/names a time it can be held against/), String(at));
  }
});

/** Two keys in turn: the first ends an hour after the second began at `change`. */
function turn(change: number): { first: SigningKey[]; second: SigningKey[]; held: HeldSigningKey[]; published: SigningKeyRecord[] } {
  const [first, second] = [signingKeys('ledger-a'), signingKeys('ledger-b')];
  const held: HeldSigningKey[] = [...second.map((key) => ({ key, notBefore: iso(change) })), ...first.map((key) => ({ key, notAfter: iso(change + HOUR) }))];
  return { first, second, held, published: [...timed(second, { notBefore: iso(change) }), ...timed(first, { notAfter: iso(change + HOUR) })] };
}

test('a signature with a part this version does not know is not judged as forged: it says that a newer version may have made it', async () => {
  const keys = signingKeys('ledger-a');
  const signer = createLocalSigner(keys, { clock: createManualClock(START) });
  const signature = await signer.sign('a statement');
  const check = (given: LedgerSignature): readonly string[] => checkSignature(given, 'a statement', importVerifyKeys(cryptoRegistry, publicOf(keys)), { require: ['ed25519'], crypto: cryptoRegistry });
  assert.deepEqual(check(signature), []);
  assert.throws(() => check({ ...signature, signedFor: 'something a later version adds' } as unknown as LedgerSignature), (error: unknown) => isPlatformError(error) && error.code === ErrorCodes.SIGNATURE_INVALID && /has a part this version does not know \(signedFor\): it may have been made by a newer version/.test(error.message));
});

test('a receipt completed days after what it records, across a change of keys: it is signed with the key of the day it is written, and the ledger verifies, purges and exports', async () => {
  const change = START + DAY;
  for (const where of ['still among the keys that sign', 'among the earlier keys'] as const) {
    const { first, second, held, published } = turn(change);
    const clock = createManualClock(START);
    const f = await fixture({ signer: createServiceSigner(createLocalSigningService(held), { clock }), clock, checkpointEvery: 2 });
    await appendEntries(f, f.shop, 2);
    // The request was decided at START, its receipt could not be written then, and is completed two days later.
    const body = executedReceipt('r-kept');
    clock.set(change + 2 * DAY);
    await appendEntries(f, f.shop, 2, 3);
    const earlier = timed(first, { notAfter: iso(change + HOUR) });
    const today = where === 'still among the keys that sign' ? createLocalSigningService(held) : createLocalSigningService(second.map((key) => ({ key, notBefore: iso(change) })), { earlier });
    const node = await fixture({ signer: createServiceSigner(today, { clock }), storage: f.storage, clock, checkpointEvery: 2 });
    const receipt = await node.ledger.writeReceipt(node.shop, body);
    assert.equal(receipt.timings.recordedAt, iso(START), where);
    const signature = receipt.signature as LedgerSignature;
    assert.equal(signature.signedAt, iso(change + 2 * DAY), where);
    assert.match(JSON.stringify(signature), /"kid":"ledger-b"/, where);
    assert.doesNotMatch(JSON.stringify(signature), /ledger-a/, where);
    await appendEntries(node, node.shop, 2, 5);
    const stored = await node.ledger.verify(node.shop);
    assert.deepEqual([stored.ok, told(stored.findings)], [true, ''], where);
    assert.deepEqual(await node.ledger.getReceipt(node.shop, 'r-kept'), receipt, where);
    const offline = verifyLedgerExport(await exportText(node, node.shop), { trustedKeys: published });
    assert.deepEqual([offline.ok, told(offline.findings)], [true, ''], where);
    clock.advance(DAY);
    assert.ok((await node.ledger.purge(node.shop, { before: iso(change) })).removed > 0, where);
  }
});

test('a signature that waited more than a minute for its turn at the ledger is made again, so that it does not stand behind later records under a key that ended meanwhile', async () => {
  const clock = createManualClock(START);
  const inner = createLocalSigner(signingKeys('ledger-a'), { clock });
  let signed = 0;
  // The first signature is made, and then the write waits: the clock moves on while it does.
  const signer: LedgerSigner = {
    publicKeys: (named) => inner.publicKeys(named),
    async sign(message) {
      const signature = await inner.sign(message);
      signed += 1;
      if (signed === 1) clock.advance(61_000);
      return signature;
    },
  };
  const f = await fixture({ signer, clock });
  const receipt = await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
  assert.equal(signed, 2);
  assert.equal((receipt.signature as LedgerSignature).signedAt, iso(START + 61_000));
  assert.deepEqual(await f.ledger.getReceipt(f.shop, 'r-1'), receipt);
  // One that did not wait is signed once.
  await f.ledger.writeReceipt(f.shop, executedReceipt('r-2'));
  assert.equal(signed, 3);
});

/** A node that has the keys of today signs a checkpoint at `signed`; then a node that is behind signs one with the first key at `signedAt`. */
async function behindASignature(signed: number, signedAt: number): Promise<{ f: Fixture; published: SigningKeyRecord[] }> {
  const { first, held, published } = turn(START);
  const ahead = createManualClock(signed);
  const f = await fixture({ signer: createServiceSigner(createLocalSigningService(held), { clock: ahead }), clock: ahead });
  await f.ledger.append(f.shop, entry(1));
  await f.ledger.checkpoint(f.shop);
  // The other node still has the file of before, in which the first key has no end, and its clock says `signedAt`.
  const behind = createManualClock(signedAt);
  const other = await fixture({ signer: createLocalSigner(first, { clock: behind }), storage: f.storage, clock: behind });
  await other.ledger.append(other.shop, entry(2));
  await other.ledger.checkpoint(other.shop);
  return { f, published };
}

test('the clocks of two signers may differ by five minutes: a key that signs behind a signature made less than that after its end is taken, and one behind a later signature is refused', async () => {
  const end = START + HOUR;
  const within = await behindASignature(end + 5 * MINUTE - 1, end - MINUTE);
  const taken = await within.f.ledger.verify(within.f.shop, { trustedKeys: within.published });
  assert.deepEqual([taken.ok, told(taken.findings)], [true, '']);
  const beyond = await behindASignature(end + 5 * MINUTE, end - MINUTE);
  const refused = await beyond.f.ledger.verify(beyond.f.shop, { trustedKeys: beyond.published });
  assert.equal(refused.ok, false);
  assert.match(told(refused.findings), /checkpoint_invalid@4: checkpoint: signature_invalid: it is signed with a key whose validity ended at 2026-12-24T09:00:00.000Z, and stands behind record 2, which was signed at 2026-12-24T09:05:00.000Z: a key signs nothing after its time/);
});

test('the limit of the order, as decision 0118 states it: records nobody signed for yet are no witness of their time, so a holder of a retired key who adds behind them is not found by it; behind one signature of the key of today they are', async () => {
  const { first, second, held, published } = turn(START + DAY);
  const end = START + DAY + HOUR;
  const begun = async (): Promise<{ f: Fixture; clock: ReturnType<typeof createManualClock> }> => {
    const clock = createManualClock(START);
    const f = await fixture({ signer: createServiceSigner(createLocalSigningService(held), { clock }), clock, checkpointEvery: 0 });
    await appendEntries(f, f.shop, 2);
    await f.ledger.checkpoint(f.shop);
    // Two days after the end of the first key the platform records more, and no checkpoint is due yet.
    clock.set(end + 2 * DAY);
    await appendEntries(f, f.shop, 2, 3);
    return { f, clock };
  };
  /** The holder of the first key dates what they add inside its time. */
  const forge = async (f: Fixture): Promise<void> => {
    const back = createManualClock(end - HOUR);
    const thief = await fixture({ signer: createLocalSigner(first, { clock: back }), storage: f.storage, clock: back, checkpointEvery: 0 });
    await thief.ledger.append(thief.shop, entry(9));
    await thief.ledger.checkpoint(thief.shop);
  };
  // The limit. A time that no signature covers is one anybody who writes to the database can set, and a
  // clock that was wrong once would stand in the ledger for good: the times of records are not held against keys.
  const open = await begun();
  await forge(open.f);
  const limit = await open.f.ledger.verify(open.f.shop, { trustedKeys: published });
  assert.deepEqual([limit.ok, told(limit.findings)], [true, '']);
  // With one signature of the key of today before it, the same addition is found, in the platform and offline.
  const closed = await begun();
  await closed.f.ledger.checkpoint(closed.f.shop);
  await forge(closed.f);
  const stored = await closed.f.ledger.verify(closed.f.shop);
  assert.equal(stored.ok, false);
  assert.match(told(stored.findings), /checkpoint_invalid@8: checkpoint: signature_invalid: it is signed with a key whose validity ended at 2026-12-25T09:00:00.000Z, and stands behind record 6, which was signed at 2026-12-27T09:00:00.000Z: a key signs nothing after its time/);
  assert.equal(stored.checkpointedThrough, 5, 'what the genuine signer signed for stays signed for, and nothing after it');
  const records = (await closed.f.ledger.read(closed.f.shop)).records;
  const offline = verifyChain(records, { ledger: 'tenant/demo-shop', firstSequence: 1, lastSequence: 8 }, { trustedKeys: published });
  assert.deepEqual([offline.ok, codes(offline.findings)], [false, ['checkpoint_invalid']]);
  // The same keys without their times take it: this is what the time of a key adds.
  assert.equal(verifyChain(records, { ledger: 'tenant/demo-shop', firstSequence: 1, lastSequence: 8 }, { trustedKeys: publicOf([...first, ...second]) }).ok, true);
});

test('the recovery a ledger remembers is looked up under the keys of its signer: one signed after the end of its key is not taken for one, and keys that cannot be had are not taken for no recovery', async () => {
  const keys = signingKeys('ledger-a');
  const clock = createManualClock(START);
  const f = await fixture({ signer: createLocalSigner(keys, { clock }), clock });
  await f.ledger.begin(f.hotel, decided);
  const { log, ledger } = tenantTarget(f.storage, f.hotel);
  const under = (signer: LedgerSigner): Promise<string | undefined> => recoveryAt(log, ledger, 1, { crypto: cryptoRegistry, signer });
  const withKeys = (records: readonly PublicKeyRecord[]): LedgerSigner => ({ sign: () => Promise.reject(new Error('not asked to sign')), publicKeys: async () => records });
  assert.equal(typeof (await under(withKeys(timed(keys, { notAfter: iso(START + 1) })))), 'string');
  assert.equal(await under(withKeys(timed(keys, { notAfter: iso(START) }))), undefined);
  // And one from before signatures named a time, by the time its statement gives.
  const g = await fixture({ signer: signerOfBefore(keys), clock: createManualClock(START) });
  await g.ledger.begin(g.hotel, decided);
  const old = tenantTarget(g.storage, g.hotel);
  const oldUnder = (records: readonly PublicKeyRecord[]): Promise<string | undefined> => recoveryAt(old.log, old.ledger, 1, { crypto: cryptoRegistry, signer: withKeys(records) });
  assert.equal(typeof (await oldUnder(timed(keys, { notAfter: iso(START + 1) }))), 'string');
  assert.equal(await oldUnder(timed(keys, { notAfter: iso(START) })), undefined);
  // A signing service that is away says nothing about the record.
  const away: LedgerSigner = { sign: () => Promise.reject(new Error('not asked to sign')), publicKeys: () => Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE, 'the signing service is away')) };
  await rejectsWith(under(away), ErrorCodes.UNAVAILABLE);
});
