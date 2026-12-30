/**
 * The offline tool on a ledger of which more is wrong than is listed one by one: it goes by the
 * verdict, and says the runs, for an exported ledger, for the ledger inside a parcel and for the
 * export a parcel is held against.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalSigningService, createManualClock, cryptoRegistry, tenantScope } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { createServiceSigner, createTrust, sealParcel, type LedgerSigner, type TarFile } from '@ameen/trust';
import { offline } from './parcel-kit.js';

const [HOUR, DAY] = [3_600_000, 86_400_000];
const START = Date.parse('2026-12-24T08:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

/**
 * The export of a ledger as the guide for a stolen key leaves it: the key signed 210 checkpoints
 * after the theft, was taken out, and two people accepted what it signed since.
 */
async function recovered(): Promise<{ lines: string[]; keys: string; signer: LedgerSigner }> {
  const theft = START + 5 * DAY;
  const clock = createManualClock(START);
  const shop = tenantScope('demo-shop');
  const [stolen, next] = ['ledger-a', 'ledger-b'].map((kid) => cryptoRegistry.generateSigningKeyPair('ed25519', { kid }).privateKey) as [ReturnType<typeof cryptoRegistry.generateSigningKeyPair>['privateKey'], ReturnType<typeof cryptoRegistry.generateSigningKeyPair>['privateKey']];
  const earlier = [{ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(stolen)), notAfter: iso(theft) }];
  const signer = createServiceSigner(createLocalSigningService([{ key: next, notBefore: iso(theft + DAY) }], { earlier: earlier as never }), { clock });
  const store = new MemoryStore();
  const trustOf = (by: LedgerSigner) => createTrust({ storage: store.storage, signer: by, clock, checkpointEvery: 0 });
  const write = async ({ ledger }: ReturnType<typeof trustOf>, n: number): Promise<void> => {
    await ledger.append(shop, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 'staff-1' }, subject: `rule:${n}`, data: { n }, occurredAt: iso(clock.now()) });
    await ledger.checkpoint(shop);
  };
  const before = trustOf(createServiceSigner(createLocalSigningService([{ key: stolen }]), { clock }));
  await write(before, 0);
  clock.set(theft + HOUR);
  for (let n = 1; n <= 210; n += 1) await write(before, n);
  clock.set(theft + DAY + HOUR);
  const now = trustOf(signer);
  await write(now, 900);
  const damage = await now.ledger.damage(shop);
  await now.ledger.recover(shop, { state: damage.state, reason: 'the key was stolen', approvedBy: ['platform:op-1', 'platform:op-2'] });
  await write(now, 901);
  const lines: string[] = [];
  for await (const line of now.ledger.export(shop)) lines.push(line);
  return { lines, keys: JSON.stringify({ keys: await signer.publicKeys() }), signer };
}

async function archive(signer: LedgerSigner, ledger: string): Promise<Buffer> {
  const files: TarFile[] = [{ path: 'tenant.json', bytes: text('{}\n') }, { path: 'ledger/000001.jsonl', bytes: text(ledger) }];
  const head = () => ({ kind: 'tenant-archive', tenantId: 'demo-shop', madeAt: '2026-12-30T10:00:00.000Z', about: { change: 'chg_1' } });
  const parts: Uint8Array[] = [];
  for await (const part of sealParcel((async function* () { yield* files; })(), { crypto: cryptoRegistry, signer, head, record: async () => undefined })) parts.push(part.slice());
  return Buffer.concat(parts);
}

test('an export in which only a run says what is wrong is NOT VERIFIED, and the tool says what and where: alone, inside a parcel, and as the export a parcel is held against', async (t) => {
  const { lines, keys, signer } = await recovered();
  const good = `${lines.join('\n')}\n`;
  // The entry that stands behind the 200th accepted finding and before the recovery is changed.
  const bad = good.replace('"n":900', '"n":90');
  assert.notEqual(bad, good);
  const run = offline(t);
  const files = { 'keys.json': keys, 'good.jsonl': good, 'bad.jsonl': bad, 'good.tar': await archive(signer, good), 'bad.tar': await archive(signer, bad) };
  const KEYS = ['--keys', 'keys.json'];
  const whole = run(files, 'good.jsonl', ...KEYS);
  assert.equal(whole.status, 0, whole.output.slice(-600));
  assert.match(whole.output.slice(-200), /^verify-ledger: VERIFIED tenant\/demo-shop, records 1 to 428 /m);
  const said = 'hash_mismatch at record 423: 1 finding that is not listed one by one: the content does not match its hash: the record was changed';
  const changed = run({}, 'bad.jsonl', ...KEYS);
  assert.equal(changed.status, 1, changed.output.slice(-600));
  assert.equal(/^(verify-ledger: )?VERIFIED/m.test(changed.output), false);
  assert.ok(changed.output.split('\n').includes(said), changed.output.slice(-600));
  assert.match(changed.output.slice(-400), /^verify-ledger: NOT VERIFIED tenant\/demo-shop, records 1 to 428 \([^)]*\); 0 findings listed one by one, and 1 more in the runs$/m);
  const json = JSON.parse(run({}, 'bad.jsonl', ...KEYS, '--json').output) as { ok: boolean; findings: unknown[]; runs: { code: string; from: number }[] };
  assert.deepEqual([json.ok, json.findings, json.runs.map(({ code, from }) => [code, from])], [false, [], [['hash_mismatch', 423]]]);
  // Inside a parcel whose own signature holds.
  assert.equal(run({}, 'good.tar', ...KEYS).status, 0);
  const inside = run({}, 'bad.tar', ...KEYS);
  assert.equal(inside.status, 1, inside.output.slice(-600));
  assert.ok(inside.output.split('\n').includes(`ledger_invalid: the ledger inside does not verify: ${said}`), inside.output.slice(-900));
  assert.match(inside.output.slice(-600), /^the ledger inside does not hold: tenant\/demo-shop/m);
  // As the export a parcel is held against.
  const against = run({}, 'good.tar', ...KEYS, '--against', 'bad.jsonl');
  assert.equal(against.status, 1, against.output.slice(-600));
  assert.ok(against.output.split('\n').includes(`ledger_invalid: the export to hold it against does not verify: ${said}`), against.output.slice(-900));
});
