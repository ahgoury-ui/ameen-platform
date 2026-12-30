/**
 * A pack of evidence over numbers that hold no record. A line of the pack names them, and the offline tool says each
 * time that only the exported ledger shows the loss; held against the export, a pack that leaves out a record that is
 * there is NOT VERIFIED. A row that was taken away and that no recovery accepted makes no pack at all.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalSigningService, createManualClock, cryptoRegistry, tenantScope, type JsonObject } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { LEDGER_STREAM, createServiceSigner, createTrust, jsonLines, sealParcel, type LedgerSigner, type TarFile } from '@ameen/trust';
import { BANK, LONG, aDay, audited } from './evidence-kit.js';
import { linesOf, offline, opened } from './parcel-kit.js';

const SHOP = tenantScope('demo-shop');
const KEYS = ['--keys', 'keys.json'] as const;

/** A ledger of eight records and more, its export, and a way to seal a pack of some of its records with the key of the ledger. */
async function ledgerOfEight(): Promise<{ exported: string; keys: string; pack(lines: readonly (number | readonly [number, number])[]): Promise<Buffer> }> {
  const clock = createManualClock(Date.parse('2026-12-24T08:00:00.000Z'));
  const signer: LedgerSigner = createServiceSigner(createLocalSigningService([{ key: cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-a' }).privateKey }]), { clock });
  const { ledger } = createTrust({ storage: new MemoryStore().storage, signer, clock, checkpointEvery: 0 });
  for (let n = 1; n <= 9; n += 1) await ledger.append(SHOP, { type: 'orders.rule.changed', actor: { kind: 'staff', id: 'staff-1' }, subject: `rule:${n}`, data: { n }, occurredAt: new Date(clock.now()).toISOString() });
  await ledger.checkpoint(SHOP);
  const exported: string[] = [];
  for await (const line of ledger.export(SHOP)) exported.push(line);
  const { records } = await ledger.read(SHOP, { limit: 100 });
  const pack = async (lines: readonly (number | readonly [number, number])[]): Promise<Buffer> => {
    const said = lines.map((line) => {
      if (typeof line !== 'number') return { missing: { from: line[0], through: line[1] }, why: 'the ledger holds no record with these numbers' };
      const { sequence, previous, hash, recordedAt, kind } = records.find((record) => record.sequence === line) as (typeof records)[number];
      return { sequence, previous, hash, recordedAt, kind, body: {} } as unknown as JsonObject;
    });
    const files = async function* (): AsyncGenerator<TarFile> {
      yield* jsonLines('records', said);
    };
    const parts: Uint8Array[] = [];
    const head = () => ({ kind: 'evidence', tenantId: 'demo-shop', madeAt: '2026-12-30T10:00:00.000Z', about: { framework: 'demo' } });
    for await (const part of sealParcel(files(), { crypto: cryptoRegistry, signer, head, record: async () => undefined })) parts.push(part.slice());
    return Buffer.concat(parts);
  };
  return { exported: `${exported.join('\n')}\n`, keys: JSON.stringify({ keys: await signer.publicKeys() }), pack };
}

test('a pack that names a record as missing which the exported ledger holds is NOT VERIFIED against it, and alone it is said every time that the line shows nothing', async (t) => {
  const { exported, keys, pack } = await ledgerOfEight();
  const run = offline(t);
  const files = { 'keys.json': keys, 'export.jsonl': exported, 'left-out.tar': await pack([4, 5, [6, 6], 7, 8]), 'whole.tar': await pack([4, 5, 6, 7, 8]), 'more.tar': await pack([[1, 3], 4, 5, [6, 7], 8]) };
  assert.equal(run(files, 'export.jsonl', ...KEYS).status, 0, 'the export verifies for itself');

  // Alone the pack fits together: nothing in it shows that record 6 is there. The tool says so, and names the number.
  const alone = run({}, 'left-out.tar', ...KEYS);
  assert.equal(alone.status, 0, alone.output);
  assert.ok(alone.output.split('\n').includes('note: the pack holds no record 6 and says that the ledger holds none: only the exported ledger can show that they were really lost'), alone.output);
  assert.match(alone.output, /^note: it names records as missing\. That the ledger holds none of them is NOT shown here: check with --against <export\.jsonl>$/m);
  const aloneJson = JSON.parse(run({}, 'left-out.tar', ...KEYS, '--json').output) as { ok: boolean; missing: unknown; notices: string[] };
  assert.deepEqual([aloneJson.ok, aloneJson.missing, aloneJson.notices.some((notice) => /record 6 .*really lost/.test(notice))], [true, [{ from: 6, through: 6 }], true]);

  // Held against the exported ledger, the record that was left out is found.
  const held = run({}, 'left-out.tar', ...KEYS, '--against', 'export.jsonl');
  assert.equal(held.status, 1, held.output);
  assert.ok(held.output.split('\n').includes('records_withheld: the pack says that the ledger holds no record 6, and the exported ledger holds record 6'), held.output);
  assert.match(held.output, /^note: the pack holds no record 6 /m, 'the numbers are named with --against too');
  assert.match(held.output, /^verify-ledger: NOT VERIFIED evidence of demo-shop/m);
  assert.equal(/^(verify-ledger: )?VERIFIED|shows what a recovery accepted/m.test(held.output), false, held.output);
  const heldJson = JSON.parse(run({}, 'left-out.tar', ...KEYS, '--against', 'export.jsonl', '--json').output) as { ok: boolean; findings: { code: string }[] };
  assert.deepEqual([heldJson.ok, heldJson.findings.map(({ code }) => code)], [false, ['records_withheld']]);

  // Several lines: each is named, and each is held against the export.
  const more = run({}, 'more.tar', ...KEYS, '--against', 'export.jsonl');
  assert.equal(more.status, 1, more.output);
  assert.match(more.output, /^records_withheld: the pack says that the ledger holds no records 1 to 3, and the exported ledger holds 3 of them, the first is record 1$/m);
  assert.match(more.output, /^records_withheld: the pack says that the ledger holds no records 6 to 7, and the exported ledger holds 2 of them, the first is record 6$/m);

  // A pack without such a line is as before: no word about missing records.
  const whole = run({}, 'whole.tar', ...KEYS, '--against', 'export.jsonl');
  assert.equal(whole.status, 0, whole.output);
  assert.equal(/missing|really lost/.test(whole.output), false, whole.output);
  assert.equal(/missing|really lost/.test(run({}, 'whole.tar', ...KEYS).output), false);
});

test('an exported ledger that does not reach over the numbers a pack names as missing shows nothing about them, and the pack is NOT VERIFIED against it', async (t) => {
  const { exported, keys, pack } = await ledgerOfEight();
  const run = offline(t);
  // Numbers beyond the end of the ledger: the export holds no such record, and cannot say that there was one.
  const beyond = run({ 'keys.json': keys, 'export.jsonl': exported, 'beyond.tar': await pack([8, 9, 10, [11, 40]]) }, 'beyond.tar', ...KEYS, '--against', 'export.jsonl');
  assert.equal(beyond.status, 1, beyond.output);
  assert.match(beyond.output, /^missing_unshown: the exported ledger holds records 1 to 10: it does not reach over records 11 to 40, which the pack names as missing, and cannot show that they were lost$/m);
});

/** Makes the store answer as one from which a row of the tenant's ledger was taken away. */
function lose(world: Awaited<ReturnType<typeof audited>>, sequence: number): void {
  const own = new WeakSet<object>();
  world.before(async (call, args) => {
    const [scope, stream, options = {}] = args as [{ tenantId: string }, string, { afterSequence?: number; limit?: number }?];
    if (call !== 'events.read' || stream !== LEDGER_STREAM || scope.tenantId !== BANK || own.has(options)) return undefined;
    const asked = { ...options, ...(options.limit === undefined ? {} : { limit: options.limit + 1 }) };
    own.add(asked);
    const rows = await world.server.modules.store.storage.events.read(scope as never, stream, asked);
    return { instead: rows.filter((row) => row.sequence !== sequence).slice(0, options.limit) };
  });
}

test('end to end: a row of a ledger is lost; no pack is made until a recovery accepted it; then the pack names the number, and the offline tool verifies it against the exported ledger', LONG, async (t) => {
  const world = await audited(t);
  await aDay(world, 'cust-901');
  const scope = tenantScope(BANK);
  const { ledger } = world.server.modules.trust;
  await ledger.checkpoint(scope);
  const before = (await ledger.read(scope, { limit: 1000 })).records;
  const lost = (before.at(-4) as (typeof before)[number]).sequence;
  lose(world, lost);
  assert.equal((await ledger.verify(scope)).ok, false, 'the ledger is damaged');

  // Damaged and not accepted: the download is cut off, and nothing that was given says of the row that it is missing.
  await assert.rejects(world.pack('demo-auditor'), /cut off|aborted|hang up|ECONNRESET/);

  const damage = await ledger.damage(scope);
  assert.deepEqual([damage.damaged, damage.beyondRecovery], [true, undefined]);
  await ledger.recover(scope, { state: damage.state, reason: 'a row was lost in a failure of the database', approvedBy: ['platform:op-1', 'platform:op-2'] });
  assert.equal((await ledger.verify(scope)).ok, true, 'the recovery accepted the loss');

  const answer = await world.pack('demo-auditor');
  assert.equal(answer.status, 200, answer.text.slice(0, 300));
  const files = await opened(answer.bytes);
  const lines = linesOf(files, 'records');
  assert.deepEqual(lines.filter((line) => line.missing !== undefined).map((line) => line.missing), [{ from: lost, through: lost }]);
  assert.equal(lines.some((line) => line.sequence === lost), false);
  const exported: string[] = [];
  for await (const line of ledger.export(scope)) exported.push(line);
  const run = offline(t);
  const base = { 'keys.json': JSON.stringify(await ledger.publicKeys()), 'export.jsonl': `${exported.join('\n')}\n`, 'pack.tar': answer.bytes };
  const whole = run(base, 'export.jsonl', ...KEYS, '--ledger', `tenant/${BANK}`);
  assert.equal(whole.status, 0, whole.output.slice(-800));
  assert.match(whole.output, /accepted by a signed recovery: /);
  const alone = run({}, 'pack.tar', ...KEYS);
  assert.equal(alone.status, 0, alone.output);
  assert.match(alone.output, new RegExp(`^note: the pack holds no record ${lost} and says that the ledger holds none: only the exported ledger can show that they were really lost$`, 'm'));
  assert.match(alone.output, /NOT shown here/);
  const held = run({}, 'pack.tar', ...KEYS, '--against', 'export.jsonl', '--ledger', `tenant/${BANK}`);
  assert.equal(held.status, 0, held.output.slice(-1200));
  assert.match(held.output, /^note: every record in it is one of the exported ledger$/m);
  assert.match(held.output, /^note: the exported ledger verifies and holds no record with the numbers the pack names as missing: it shows what a recovery accepted as lost$/m);
});
