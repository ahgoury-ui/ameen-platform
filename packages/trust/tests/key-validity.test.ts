/**
 * Keys with a time of validity: which key signs when, and what a signature is held against, in the
 * platform and in the offline check. Ledgers of keys without such a time verify as before.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ErrorCodes,
  createLocalSigningService,
  createManualClock,
  cryptoRegistry,
  isPlatformError,
  type HeldSigningKey,
  type ManualClock,
  type SigningKey,
  type SigningKeyRecord,
} from '@ameen/kernel';
import { createLocalSigner, createServiceSigner, verifyChain, verifyLedgerExport, verifyParcel, type LedgerRecord, type LedgerSigner } from '../src/index.js';
import { sealParcel } from '../src/parcel/seal.js';
import { DAY, START, appendEntries, entry, executedReceipt, exportText, fixture, recordsOf, rejectsWith, signingKeys } from './helpers.js';

const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
/** The moment the second key begins to sign. The first stays valid for an hour more, for what was on its way. */
const CHANGE = START + DAY;

interface Rotation {
  readonly first: readonly SigningKey[];
  readonly second: readonly SigningKey[];
  readonly held: readonly HeldSigningKey[];
  readonly signer: LedgerSigner;
  readonly clock: ManualClock;
}

function rotation(clock = createManualClock(START)): Rotation {
  const [first, second] = [signingKeys('ledger-a'), signingKeys('ledger-b')];
  const held: HeldSigningKey[] = [...second.map((key) => ({ key, notBefore: iso(CHANGE) })), ...first.map((key) => ({ key, notAfter: iso(CHANGE + HOUR) }))];
  return { first, second, held, clock, signer: createServiceSigner(createLocalSigningService(held), { clock }) };
}

const kidsOf = (record: LedgerRecord): string[] => {
  const signature = record.body['signature'] as unknown as { kid?: string; signatures?: { kid: string }[] };
  return [...new Set(signature.signatures ? signature.signatures.map(({ kid }) => kid) : [String(signature.kid)])];
};
const messages = (findings: readonly { code: string; sequence?: number; detail: string }[]): string => findings.map(({ code, sequence, detail }) => `${code}@${sequence}: ${detail}`).join('\n');

test('a change of signing keys at a set time: each checkpoint is signed with the key valid at its own time, and the ledger verifies across the change, in the platform and offline', async () => {
  const { signer, clock } = rotation();
  const f = await fixture({ signer, clock, checkpointEvery: 2 });
  await appendEntries(f, f.shop, 2);
  await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
  clock.set(CHANGE - 1);
  await f.ledger.checkpoint(f.shop);
  clock.set(CHANGE);
  await f.ledger.checkpoint(f.shop);
  clock.advance(2 * HOUR);
  await appendEntries(f, f.shop, 2, 3);
  const lines = await exportText(f, f.shop);
  const checkpoints = recordsOf(lines).filter((record) => record.kind === 'checkpoint');
  const byTime = checkpoints.map((record) => [Date.parse((record.body['statement'] as { createdAt: string }).createdAt) < CHANGE, kidsOf(record)] as const);
  assert.ok(byTime.some(([before]) => before) && byTime.some(([before]) => !before));
  for (const [before, kids] of byTime) assert.deepEqual(kids, [before ? 'ledger-a' : 'ledger-b']);

  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  assert.ok(await f.ledger.getReceipt(f.shop, 'r-1'), 'a receipt of the earlier key is still read');
  const keys = (await signer.publicKeys()) as readonly SigningKeyRecord[];
  assert.ok(keys.every((key) => key.notBefore !== undefined || key.notAfter !== undefined), 'the published keys say when they are valid');
  const offline = verifyLedgerExport(lines, { trustedKeys: keys });
  assert.deepEqual([offline.ok, messages(offline.findings)], [true, '']);
  // The header of the export, made after the change, is under the second key.
  assert.match(lines[0] ?? '', /"kid":"ledger-b"/);
});

test('a key that was retired signs nothing later: a checkpoint under it with a time after its end is refused, in the platform and offline', async () => {
  const { first, signer, clock } = rotation();
  const f = await fixture({ signer, clock, checkpointEvery: 2 });
  await appendEntries(f, f.shop, 2);
  clock.set(CHANGE + 3 * HOUR);
  await appendEntries(f, f.shop, 2, 3);
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  // Somebody has the first key, as a node does that still runs with the file of before, or a thief: they sign as if it had no end.
  const thief = await fixture({ signer: createLocalSigner(first, { clock }), storage: f.storage, clock, checkpointEvery: 2 });
  await appendEntries(thief, thief.shop, 2, 5);
  const stored = await f.ledger.verify(f.shop);
  assert.equal(stored.ok, false);
  assert.match(messages(stored.findings), /checkpoint_invalid@\d+: checkpoint: signature_invalid: the ed25519 key ledger-a was no longer valid at 2026-12-25T11:00:00.000Z, the time its signature is held against/);
  // What the genuine signer signed before it stays signed for.
  assert.equal(stored.checkpointedThrough, 5);
  const records = (await f.ledger.read(f.shop)).records;
  const trusted = (await signer.publicKeys()) as readonly SigningKeyRecord[];
  // The same keys without their times accept it: that is what a time of validity adds.
  const unbounded = trusted.map(({ alg, kid, spki }) => ({ alg, kid, spki }));
  const expect = { ledger: 'tenant/demo-shop', firstSequence: 1, lastSequence: records.at(-1)?.sequence ?? 0 };
  assert.equal(verifyChain(records, expect, { trustedKeys: unbounded }).ok, true);
  assert.equal(verifyChain(records, expect, { trustedKeys: trusted }).ok, false);
});

test('a retired key whose holder gives what they sign an earlier time is found by the order of the ledger', async () => {
  const { first, signer, clock } = rotation();
  const f = await fixture({ signer, clock, checkpointEvery: 2 });
  await appendEntries(f, f.shop, 2);
  clock.set(CHANGE + 3 * HOUR);
  await appendEntries(f, f.shop, 2, 3);
  // The thief sets the clock back into the time the stolen key was valid for.
  const back = createManualClock(CHANGE - HOUR);
  const thief = await fixture({ signer: createLocalSigner(first, { clock: back }), storage: f.storage, clock: back, checkpointEvery: 2 });
  await appendEntries(thief, thief.shop, 2, 5);
  const stored = await f.ledger.verify(f.shop);
  assert.match(messages(stored.findings), /checkpoint_invalid@\d+: checkpoint: signature_invalid: it is signed with a key whose validity ended at 2026-12-25T09:00:00.000Z, and stands behind record \d, which was written at 2026-12-25T11:00:00.000Z: a key signs nothing after its time/);
  const offline = verifyLedgerExport(await exportText(await fixture({ signer: createLocalSigner(first, { clock: back }), storage: f.storage, clock: back }), f.shop), { trustedKeys: await signer.publicKeys() });
  assert.equal(offline.ok, false);
  assert.match(messages(offline.findings), /a key signs nothing after its time/);
});

test('of several keys that are valid the one whose time began last signs, wherever it stands in the list', async () => {
  const clock = createManualClock(CHANGE + 1);
  const [first, second] = [signingKeys('ledger-a'), signingKeys('ledger-b')];
  // Oldest first, as a service outside may list them: both are valid in the hour after the change.
  const held: HeldSigningKey[] = [...first.map((key) => ({ key, notAfter: iso(CHANGE + HOUR) })), ...second.map((key) => ({ key, notBefore: iso(CHANGE) }))];
  const signature = await createServiceSigner(createLocalSigningService(held), { clock }).sign('a statement');
  assert.match(JSON.stringify(signature), /"kid":"ledger-b"/);
  assert.doesNotMatch(JSON.stringify(signature), /ledger-a/);
  // Before the second began, the first signs, and one that has no beginning is older than any that has one.
  clock.set(CHANGE - 1);
  assert.match(JSON.stringify(await createServiceSigner(createLocalSigningService(held), { clock }).sign('a statement')), /"kid":"ledger-a"/);
});

test('when no signing key is valid, nothing is signed: the refusal names the time, a due checkpoint is reported, and the ledger stops at its limit', async () => {
  const clock = createManualClock(START);
  const held = signingKeys('ledger-a').map((key) => ({ key, notAfter: iso(START + HOUR) }));
  const failures: unknown[] = [];
  const signer = createServiceSigner(createLocalSigningService(held), { clock });
  const f = await fixture({ signer, clock, checkpointEvery: 2, maxUnsigned: 2, onCheckpointFailure: (_ledger, error) => void failures.push(error) });
  await appendEntries(f, f.shop, 2);
  clock.set(START + HOUR);
  const refused = await rejectsWith(signer.sign('x'), ErrorCodes.CREDENTIAL_MISSING);
  assert.match(refused.message, /no Ed25519 signing key is valid at 2026-12-24T09:00:00.000Z/);
  await appendEntries(f, f.shop, 2, 3);
  assert.ok(failures.length > 0 && failures.every((error) => isPlatformError(error) && error.code === ErrorCodes.CREDENTIAL_MISSING));
  await rejectsWith(f.ledger.append(f.shop, entry(5)), ErrorCodes.UNAVAILABLE);
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
});

test('a key that is not valid yet signs nothing, and a signature under it with an earlier time is refused', async () => {
  const { second, signer, clock } = rotation();
  const f = await fixture({ signer, clock, checkpointEvery: 2 });
  await appendEntries(f, f.shop, 2);
  const early = await fixture({ signer: createLocalSigner(second, { clock }), storage: f.storage, clock, checkpointEvery: 2 });
  await appendEntries(early, early.shop, 2, 3);
  assert.match(messages((await f.ledger.verify(f.shop)).findings), /the ed25519 key ledger-b was not yet valid at 2026-12-24T08:00:00.000Z/);
});

test('what is signed for somebody outside is held against the same times: a parcel signed under a retired key after its end is refused, one signed in its time verifies', async () => {
  const { first, signer, clock } = rotation();
  const trusted = await signer.publicKeys();
  const parcel = async (by: LedgerSigner, madeAt: string): Promise<Uint8Array[]> => {
    const parts: Uint8Array[] = [];
    const files = (async function* () {
      yield { path: 'notes.txt', bytes: new TextEncoder().encode('one file') };
    })();
    for await (const part of sealParcel(files, { crypto: cryptoRegistry, signer: by, head: () => ({ kind: 'evidence', tenantId: 'demo-shop', madeAt, about: {} }), record: async () => undefined })) parts.push(part);
    return parts;
  };
  const check = async (parts: Uint8Array[]) => verifyParcel((async function* () { yield* parts; })(), { trustedKeys: trusted });
  const [inside, outside] = [iso(clock.now()), iso(CHANGE + 2 * HOUR)];
  const inTime = await check(await parcel(signer, inside));
  assert.deepEqual([inTime.ok, inTime.findings], [true, []]);
  // Whoever holds the first key signs later than its end; what the parcel says of its own time does not help them.
  const late = await check(await parcel(createLocalSigner(first, { clock: createManualClock(CHANGE + 2 * HOUR) }), inside));
  assert.equal(late.ok, false);
  assert.match(late.findings.map(({ detail }) => detail).join(), /was no longer valid at 2026-12-25T10:00:00.000Z/);
  // A parcel from before signatures named their time is held against the time it says it was made at.
  const before: LedgerSigner = { sign: (message) => createLocalSigningService(first.map((key) => ({ key }))).sign(first.map(({ alg, kid }) => ({ alg, kid })), message), publicKeys: async () => trusted };
  const old = await check(await parcel(before, inside));
  assert.deepEqual([old.ok, old.findings], [true, []]);
  const oldLate = await check(await parcel(before, outside));
  assert.equal(oldLate.ok, false);
  assert.match(oldLate.findings.map(({ detail }) => detail).join(), /was no longer valid at 2026-12-25T10:00:00.000Z/);
});

test('a time of validity that cannot be read is refused, and never counts as no bound', async () => {
  const [key] = signingKeys('ledger-a');
  assert.ok(key);
  for (const bad of [{ notAfter: 'tomorrow' }, { notBefore: '2027-01-05' }, { notBefore: '2027-01-05T00:00:00+04:00' }, { notBefore: iso(CHANGE), notAfter: iso(CHANGE) }]) {
    const signer = createServiceSigner(createLocalSigningService([{ key, ...bad }]));
    await rejectsWith(signer.sign('x'), ErrorCodes.UNAVAILABLE);
    const record = { ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)), ...bad };
    assert.throws(() => verifyChain([], { ledger: 'tenant/demo-shop', firstSequence: 1, lastSequence: 0 }, { trustedKeys: [record] }), (error: unknown) => isPlatformError(error) && error.code === ErrorCodes.VALIDATION_FAILED, JSON.stringify(bad));
  }
});
