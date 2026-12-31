/** Who is known by the same id and signed in at a lower level is shown nothing of a run: only that something waits. Decision 0122. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuthLevel, TurnResponse } from '@ameen/kernel';
import { audits } from './harness.js';
import { DAY, PAUSE, SHOP, runBench, staff, type RunBench } from './runs-kit.js';

const small = () => runBench([PAUSE], { results: { 'orders.status': { id: 'ab-1001', state: 'shipped', total: 50 } } });
const say = async (b: RunBench, text: string, authLevel: AuthLevel, sessionId = 's-1', locale = 'en'): Promise<TurnResponse> => (await b.tell(text, { customer: { id: 'cust-7', authLevel }, sessionId, locale })).response;
const shows = (response: TurnResponse): boolean => /ab-1001|Pause|parcel is back/i.test(JSON.stringify([response.text, response.ui]));

test('the question of a run is not shown at a lower level of sign-in than its customer had; signed in as then, it is', async () => {
  const b = small();
  await say(b, 'pause my delivery', 'authenticated');
  assert.equal(shows(await say(b, 'ab-1001', 'authenticated')), true);
  const [run] = (await b.runtime.runs.list(SHOP)).items;
  const kept = await b.store.read(SHOP, run?.id ?? '');
  // Something has happened for it, so its question comes back in other conversations.
  if (kept) await b.store.note(SHOP, kept, { ...kept.record, acted: true });
  for (const [locale, line] of [['en', /please sign in the way you did then/], ['ar', /يرجى تسجيل الدخول/]] as const) {
    const first = await say(b, 'opening hours', 'identified', `low-${locale}`, locale);
    assert.match(first.text, line);
    assert.equal(shows(first), false, first.text);
    assert.doesNotMatch((await say(b, 'opening hours', 'identified', `low-${locale}`, locale)).text, line, 'once in a conversation');
  }
  // The conversation the question stands in goes on at the lower level: a yes there is none, and the card is not shown again.
  const low = await say(b, 'yes', 'identified');
  assert.match(low.text, /please sign in the way you did then/);
  assert.deepEqual([shows(low), audits(b, 'runtime.run.assented').length, b.executed.get('orders.pause')], [false, 0, undefined]);
  const back = await say(b, 'hello', 'authenticated', 's-9');
  assert.equal(shows(back), true, back.text);
  await say(b, 'yes', 'authenticated', 's-9');
  assert.equal(b.executed.get('orders.pause'), 1);
});

test('what a run had to say waits for the sign-in too, and is not lost meanwhile', async () => {
  const b = small();
  for (const text of ['pause my delivery', 'ab-1001', 'yes']) await say(b, text, 'authenticated');
  const [run] = (await b.runtime.runs.list(SHOP)).items;
  await b.runtime.runs.report(SHOP, run?.id ?? '', { principal: staff('omar'), event: 'parcel-back' });
  await b.jobs();
  const low = await say(b, 'opening hours', 'identified', 's-2');
  assert.match(low.text, /please sign in the way you did then/);
  assert.equal(shows(low), false, low.text);
  assert.match((await say(b, 'opening hours', 'authenticated', 's-3')).text, /The parcel is back/);
  assert.doesNotMatch((await say(b, 'opening hours', 'identified', 's-4')).text, /sign in the way/, 'nothing waits any more');
});

test('a run is held to the highest level its customer was there at, and what is over says nothing', async () => {
  const b = small();
  await say(b, 'pause my delivery', 'identified');
  await say(b, 'ab-1001', 'step_up');
  const [run] = (await b.runtime.runs.list(SHOP)).items;
  const kept = await b.store.read(SHOP, run?.id ?? '');
  assert.equal(kept?.record.level, 'step_up');
  if (kept) await b.store.note(SHOP, kept, { ...kept.record, acted: true });
  assert.equal(shows(await say(b, 'opening hours', 'authenticated', 's-2')), false);
  b.clock.advance(8 * DAY);
  await b.jobs();
  await say(b, 'opening hours', 'step_up', 's-3');
  assert.doesNotMatch((await say(b, 'opening hours', 'authenticated', 's-4')).text, /sign in the way/);
});
