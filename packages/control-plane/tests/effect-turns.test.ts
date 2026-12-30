/** Whose turn it is to have an effect made: few at a time, one of each tenant, and nobody again before those who were sent away. Decision 0121. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, tenantScope } from '@ameen/kernel';
import { WAITS_MS, turnstile } from '../src/effects/turns.js';

const [SHOP, HOTEL, BANK, CLINIC] = ['demo-shop', 'demo-hotel', 'demo-bank', 'demo-clinic'].map(tenantScope) as [ReturnType<typeof tenantScope>, ReturnType<typeof tenantScope>, ReturnType<typeof tenantScope>, ReturnType<typeof tenantScope>];
const busy = (error: unknown): boolean => error instanceof PlatformError && error.code === ErrorCodes.RATE_LIMITED;

function kit() {
  let now = 0;
  const turn = turnstile(() => now);
  /** Goes in and stays until it is told to go. */
  const enter = async (scope: typeof SHOP): Promise<() => Promise<void>> => {
    let leave = (): void => undefined;
    const held = new Promise<void>((resolve) => (leave = resolve));
    let inside = (): void => undefined;
    const reached = new Promise<void>((resolve) => (inside = resolve));
    const work = turn(scope, () => (inside(), held));
    await Promise.race([reached, work]);
    return async () => (leave(), work);
  };
  return { enter, wait: (ms: number) => void (now += ms) };
}

test('two at a time, and one of each tenant', async () => {
  const { enter } = kit();
  const leave = await enter(SHOP);
  await assert.rejects(enter(SHOP), busy);
  await enter(HOTEL);
  await assert.rejects(enter(BANK), busy);
  await leave();
  await (await enter(BANK))();
});

test('two tenants cannot keep both places from the others: who was sent away comes before who just had a turn', async () => {
  const { enter } = kit();
  const [shop, hotel] = [await enter(SHOP), await enter(HOTEL)];
  await assert.rejects(enter(BANK), busy);
  await shop();
  await assert.rejects(enter(SHOP), busy, 'the place is for the one who was sent away');
  const bank = await enter(BANK);
  await assert.rejects(enter(CLINIC), busy);
  await hotel();
  await assert.rejects(enter(HOTEL), busy, 'two came before');
  await (await enter(SHOP))();
  await (await enter(CLINIC))();
  await (await enter(HOTEL))();
  await bank();
});

test('a place is kept for a while only, and only one for each who was sent away', async () => {
  const { enter, wait } = kit();
  const [shop, hotel] = [await enter(SHOP), await enter(HOTEL)];
  await assert.rejects(enter(BANK), busy);
  await Promise.all([shop(), hotel()]);
  await (await enter(SHOP))();
  const again = await enter(HOTEL);
  await assert.rejects(enter(SHOP), busy, 'the other place is kept');
  wait(WAITS_MS + 1);
  await (await enter(SHOP))();
  await again();
});

test('a turn that fails is over too', async () => {
  const turn = turnstile(() => 0);
  await assert.rejects(turn(SHOP, () => Promise.reject(new Error('broken'))), /broken/);
  assert.equal(await turn(SHOP, async () => 1), 1);
});
