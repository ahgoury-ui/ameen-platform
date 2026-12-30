/** What the tests of the order of a ledger share: nodes with a key file and a clock, a busy ledger, and a key that was taken out. */
import assert from 'node:assert/strict';
import { createLocalSigningService, createManualClock, cryptoRegistry, type HeldSigningKey, type ManualClock, type SigningKey, type SigningKeyRecord } from '@ameen/kernel';
import { createServiceSigner, verifyLedgerExport, type LedgerRecord, type LedgerVerification } from '../src/index.js';
import type { FakeStorage } from './fake-storage.js';
import { DAY, START, entry, executedReceipt, exportText, fixture, signingKeys, type Fixture } from './helpers.js';

export const HOUR = 3_600_000;
export const MINUTE = 60_000;
export const iso = (ms: number): string => new Date(ms).toISOString();
export const decided = { reason: 'looked at by two people', approvedBy: ['platform:op-1', 'platform:op-2'] };
export const KEYS: readonly SigningKey[][] = ['ledger-a', 'ledger-b', 'ledger-c'].map((kid) => signingKeys(kid));
export const open = (keys: readonly SigningKey[], times: { notBefore?: string; notAfter?: string }): SigningKeyRecord[] => keys.map((key) => ({ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)), ...times }) as SigningKeyRecord);
export const told = (result: LedgerVerification): string => result.findings.slice(0, 3).map(({ code, sequence, detail }) => `${code}@${sequence}: ${detail}`).join('\n');
export const kidOf = (signature: unknown): string => JSON.stringify(signature).match(/"kid":"([^"]+)"/)?.[1] ?? '';

/** The times of each key after changes at these moments: key n begins at change n and ends an hour after the next. */
export function times(changes: readonly number[], n: number): { notBefore?: string; notAfter?: string } {
  const [begins, next] = [changes[n - 1], changes[n]];
  return { ...(n === 0 || begins === undefined ? {} : { notBefore: iso(begins) }), ...(next === undefined ? {} : { notAfter: iso(next + HOUR) }) };
}

/** The key file as it is after these changes: every key that was not taken out, with its times. */
export const file = (changes: readonly number[]): HeldSigningKey[] => KEYS.slice(0, changes.length + 1).flatMap((keys, n) => keys.map((key) => ({ key, ...times(changes, n) })));

/** A node that has this key file and this clock, on the storage of another or on its own. */
export function node(storage: FakeStorage | undefined, held: readonly HeldSigningKey[], clock: ManualClock, earlier: readonly SigningKeyRecord[] = []): Promise<Fixture> {
  return fixture({ signer: createServiceSigner(createLocalSigningService(held, { earlier }), { clock }), ...(storage ? { storage } : {}), clock, checkpointEvery: 0 });
}

/** `count` receipts, an entry and a checkpoint after every tenth: eleven signatures for ten receipts. Returns the key of the last receipt. */
export async function busy(f: Fixture, count: number, from: number): Promise<string> {
  let kid = '';
  for (let n = from; n < from + count; n += 1) {
    kid = kidOf((await f.ledger.writeReceipt(f.shop, executedReceipt(`r-${n}`))).signature);
    if ((n + 1) % 10 !== 0) continue;
    await f.ledger.append(f.shop, entry(n));
    await f.ledger.checkpoint(f.shop);
  }
  return kid;
}

export async function healthy(f: Fixture, label: string): Promise<LedgerVerification> {
  const stored = await f.ledger.verify(f.shop);
  assert.deepEqual([stored.ok, told(stored)], [true, ''], label);
  const offline = verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: await f.signer.publicKeys() });
  assert.deepEqual([offline.ok, told(offline)], [true, ''], `${label}, offline`);
  return stored;
}

export async function recover(f: Fixture): Promise<void> {
  const damage = await f.ledger.damage(f.shop);
  assert.deepEqual([damage.damaged, damage.beyondRecovery], [true, undefined]);
  await f.ledger.recover(f.shop, { ...decided, state: damage.state });
}

export const recordsIn = (f: Fixture): LedgerRecord[] => f.stream().events.map((event) => event.data as unknown as LedgerRecord);

/** A key that was stolen at `theft` and taken out a day later, as the guide says: the next key begins then, the stolen one ends at the theft. */
export async function takenOut(signedSince: number): Promise<{ f: Fixture; clock: ManualClock; theft: number; earlier: SigningKeyRecord[] }> {
  const theft = START + 5 * DAY;
  const clock = createManualClock(START);
  const a = await node(undefined, file([]), clock);
  await busy(a, 20, 0);
  // Until the theft is noticed the platform goes on signing with the key.
  for (let part = 0; part < signedSince; part += 50) {
    clock.set(theft + HOUR + part * (HOUR / 50));
    await busy(a, 50, 20 + part);
  }
  clock.set(theft + DAY);
  const earlier = open(KEYS[0] as SigningKey[], { notAfter: iso(theft) });
  const today = (KEYS[1] as SigningKey[]).map((key) => ({ key, notBefore: iso(theft + DAY) }));
  const f = await node(a.storage, today, clock, earlier);
  assert.equal(await busy(f, 10, 20 + signedSince), 'ledger-b');
  return { f, clock, theft, earlier };
}
