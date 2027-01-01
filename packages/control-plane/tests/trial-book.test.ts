/** The records of trials by themselves: whoever goes on with one takes its place and its address anew, so that what was read before is not removed any more. Decision 0128. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { createBook } from '../src/trials/records.js';

const ID = 'trial-abcdefghijklmnop';

function bookAt() {
  let now = Date.parse('2027-01-01T00:00:00.000Z');
  const clock = { now: () => now };
  const book = createBook({ storage: new MemoryStore({ clock }).storage, reservedScope: () => tenantScope('ameen-platform'), clock, crypto: cryptoRegistry, keyed: async (purpose, text) => `${purpose}:${text}` });
  return { book, clock, later: (ms: number) => void (now += ms) };
}

test('a place that is taken again is another one than was read: only that one can be freed', async () => {
  const { book, later } = bookAt();
  const limits = { atOnce: 1, perDay: 1 };
  assert.equal(await book.places.take(ID, limits), true);
  const first = (await book.places.read()).names[ID];
  later(660_000);
  assert.equal(await book.places.take(ID, limits), true, 'also when all are taken');
  await book.places.free(ID, first);
  const { names, made } = await book.places.read();
  assert.deepEqual([Object.keys(names), made], [[ID], 1]);
  await book.places.free(ID, names[ID]);
  assert.deepEqual((await book.places.read()).names, {});
});

test('an address that is given to the same trial again is not forgotten by whoever read it before', async () => {
  const { book, clock, later } = bookAt();
  await book.addresses.give('somebody', ID);
  later(660_000);
  const [old] = await book.addresses.olderThan(clock.now() - 600_000);
  assert.equal(old?.id, ID);
  assert.equal(await book.addresses.give('somebody', 'trial-ponmlkjihgfedcba'), ID, 'another does not get it');
  assert.equal(await book.addresses.give('somebody', ID), ID);
  await book.addresses.forget('somebody', ID, old?.version);
  assert.equal((await book.addresses.get('somebody'))?.value.id, ID);
  assert.deepEqual(await book.addresses.olderThan(clock.now() - 600_000), []);
});
