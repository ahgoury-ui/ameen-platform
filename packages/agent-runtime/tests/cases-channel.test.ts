/** What a channel says of a message it did not take, and of the sign-in of its conversation. Decision 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, type AuthLevel, type HandoffMessage, type OutboundPort } from '@ameen/kernel';
import { ESCALATES, SHOP, caseBench } from './cases-kit.js';
import { staff } from './runs-kit.js';

const NOTE = 'order note: leave it at the door';
const SARA = { principal: staff('staff-sara') };

const at = (authLevel: AuthLevel) => ({ channel: { kind: 'push', address: 'device-1' }, customer: { id: 'cust-7', authLevel } });

async function bench(port: Partial<OutboundPort>, level: AuthLevel) {
  const h = await caseBench({ ...ESCALATES, runtime: { outbound: { canSend: () => true, send: async () => undefined, ...port } } }, []);
  await h.tell(NOTE, at(level));
  await h.tell('yes', at(level));
  const { id } = await h.only();
  await h.runtime.desk.take(SHOP, id, SARA);
  await h.work();
  return { h, id, write: async (text: string) => {
    await h.runtime.desk.send(SHOP, id, { ...SARA, text, key: `key-${text.length}-message` });
    await h.work();
  }, lines: async () => (await h.runtime.desk.get(SHOP, id, SARA)).lines.filter(({ from }) => from === 'staff') };
}

test('a channel that says that trying again is of no use is not asked again, and staff see why', async () => {
  let [tries, closed] = [0, false];
  const { h, write, lines } = await bench({ send: async () => {
    tries += 1;
    if (closed) throw new PlatformError(ErrorCodes.FORBIDDEN, 'closed', { details: { final: true, reason: 'window_closed' } });
  } }, 'authenticated');
  closed = true;
  tries = 0;
  await write('Your parcel is here.');
  await write('Please come by.');
  assert.equal(tries, 1);
  assert.deepEqual((await lines()).map(({ fetched, notSent }) => [fetched, notSent]), [[false, 'window_closed'], [false, 'window_closed']]);
  closed = false;
  assert.deepEqual((await h.tell('hello?', at('authenticated'))).response.handoff?.messages.map(({ text }) => text), ['Your parcel is here.', 'Please come by.']);
  assert.equal((await lines()).some(({ notSent }) => notSent !== undefined), false);
});

test('a reason that is no plain word is not passed on', async () => {
  const { write, lines } = await bench({ send: async (_scope, _to, { from }) => {
    if (from === 'person') throw new PlatformError(ErrorCodes.FORBIDDEN, 'x', { details: { final: true, reason: 'to 971500000001' } });
  } }, 'authenticated');
  await write('Hello.');
  assert.deepEqual((await lines()).map(({ notSent }) => notSent), ['failed']);
});

test('when the sign-in of the conversation has ended, what a person wrote waits and the customer is told so; what became of the case goes out', async () => {
  const sent: HandoffMessage[] = [];
  const waits: string[] = [];
  let level: AuthLevel = 'authenticated';
  const { h, id, write } = await bench({ send: async (_scope, _to, message) => void sent.push(message), level: async () => level, waits: async (_scope, _to, message) => void waits.push(message) }, 'authenticated');
  await write('First.');
  assert.deepEqual([sent.at(-1)?.text, waits.length], ['First.', 0]);
  level = 'identified';
  await write('Your balance is 12.');
  assert.equal(sent.at(-1)?.text, 'First.');
  assert.equal(new Set(waits).size, 1);
  await h.runtime.desk.end(SHOP, id, { ...SARA, as: 'solved' });
  await h.work();
  assert.match(sent.at(-1)?.text ?? '', /has ended your request/);
  assert.equal(sent.some(({ text }) => text.includes('balance')), false);
});

test('a level the channel cannot tell is the lowest', async () => {
  const sent: HandoffMessage[] = [];
  const { write } = await bench({ send: async (_scope, _to, message) => void sent.push(message), level: async () => Promise.reject(new Error('no store')) }, 'identified');
  await write('Your balance is 12.');
  assert.deepEqual(sent.map(({ from }) => from), ['platform']);
});
