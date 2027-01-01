/** The check of an exported ledger's statements about usage, as somebody runs it who has the export and the keys. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { NO_FIGURES } from '@ameen/trust';
import { FEBRUARY, HOUR, SHOP, checkedPlan, office, type Office } from '../../packages/control-plane/tests/metering-kit.js';
import { ROOT } from './server-helpers.js';

/** A January with three turns that is over. */
async function january(): Promise<Office> {
  const at = await office();
  await at.plan(checkedPlan(), '2027-01');
  for (const id of ['a', 'b', 'c']) await at.turn(id);
  at.time.now = FEBRUARY;
  return at;
}

function runner(t: TestContext): (lines: readonly string[], keys: unknown, ...more: string[]) => { readonly code: number | null; readonly said: string } {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-usage-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return (lines, keys, ...more) => {
    writeFileSync(join(folder, 'export.jsonl'), `${lines.join('\n')}\n`);
    writeFileSync(join(folder, 'keys.json'), JSON.stringify({ keys }));
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--conditions=ameen-source', '--import', 'tsx', join(ROOT, 'tools', 'verify-usage.mjs'), join(folder, 'export.jsonl'), ...(keys === undefined ? [] : ['--keys', join(folder, 'keys.json')]), ...more], { cwd: ROOT, encoding: 'utf8' });
    return { code: status, said: `${stdout}${stderr}` };
  };
}

test('a statement that is what the ledger holds passes, with the lines of its invoice; an export that was changed does not', async (t) => {
  const at = await january();
  await at.server().usage.tend();
  await at.turn('d');
  const check = runner(t);
  const lines = await at.exported();
  const good = check(lines, at.keys, '--ledger', 'tenant/demo-shop', '--lines');
  assert.equal(good.code, 0, good.said);
  for (const pattern of [/2027-01 {2}counted again and the same .*3 turns/, /turns: used 3, included 2, charged 1 at 0\.1 = 0\.1 XTS/, /total 10\.1 XTS, without tax/, /2027-02 {2}not closed: .*1 turns/, /VERIFIED tenant\/demo-shop, 1 closed months, 0 wrong/]) assert.match(good.said, pattern);

  const turns = lines.findIndex((line) => line.includes('"requestId":"b"'));
  assert.ok(turns > 0);
  const cut = check(lines.filter((_line, index) => index !== turns), at.keys);
  assert.deepEqual([cut.code, /NOT VERIFIED/.test(cut.said)], [1, true], cut.said);
  const changed = check(lines.map((line) => line.replace('"turns":3', '"turns":2')), at.keys);
  assert.equal(changed.code, 1);
  assert.equal(check(lines, undefined).code, 2, 'without keys nothing is said to be genuine');
});

test('a statement that is signed and wrong is found, by whom and whatever it was signed', async (t) => {
  const at = await january();
  await at.server().inside(({ meter }) => meter.refresh(SHOP));
  const { sequence = 0 } = (await at.records()).at(-1) ?? {};
  await at.entry('metering.period.closed', { period: '2027-01', through: sequence, figures: { ...NO_FIGURES, turns: 30, messages: { web: 30 } } as unknown as JsonObject, plans: [], planAt: 0 });
  const { code, said } = runner(t)(await at.exported(), at.keys);
  assert.equal(code, 1);
  assert.match(said, /WRONG 2027-01[^]*stated: .*30 turns[^]*counted: .*3 turns/);
  assert.equal((await at.recount()).periods.length, 0, 'and it closed nothing');
  // The month is closed by a true one afterwards, and the wrong one is still told of.
  await at.server().usage.tend();
  const after = await at.recount();
  assert.deepEqual([after.ok, after.periods.map(({ figures }) => figures.turns)], [false, [3]]);
});

test('after retention a statement is still signed, and the check says that it did not count it again', async (t) => {
  const at = await january();
  await at.server().usage.tend();
  at.time.now = Date.parse('2027-03-01T02:00:00.000Z');
  await at.turn('m');
  await at.server().usage.tend();
  at.time.now = Date.parse('2027-04-01T02:00:00.000Z');
  await at.server().usage.tend();
  await at.purge(FEBRUARY - HOUR);
  const { code, said } = runner(t)(await at.exported(), at.keys);
  assert.equal(code, 0, said);
  assert.match(said, /2027-01 {2}stated, not counted again .*3 turns/);
  assert.match(said, /2027-03 {2}counted again and the same .*1 turns/);
});

test('an export that begins on the last day of a month is not called wrong for what retention took', async (t) => {
  const at = await january();
  at.time.now = Date.parse('2027-01-31T22:00:00.000Z');
  const startedAt = new Date(at.time.now).toISOString();
  await at.turn('left');
  at.time.now += 2 * HOUR - 60_000;
  await at.turn('last');
  at.time.now = FEBRUARY;
  await at.server().usage.tend();
  await at.entry('runtime.turn.failed', { requestId: 'left', startedAt });
  at.time.now = Date.parse('2027-03-01T02:00:00.000Z');
  await at.server().usage.tend();
  await at.purge(Date.parse('2027-01-31T23:00:00.000Z'));
  const { code, said } = runner(t)(await at.exported(), at.keys);
  assert.equal(code, 0, said);
  assert.match(said, /2027-01 {2}stated, not counted again .*5 turns/);
  assert.match(said, /2027-02 {2}stated, not counted again .*-1 turns/);
});
