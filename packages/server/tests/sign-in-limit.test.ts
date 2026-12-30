/** The limit on failed sign-ins answers those who fail, and nobody else behind the same address. */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import type { Identity } from '@ameen/identity';
import { ErrorCodes, PlatformError, createManualClock, cryptoRegistry, tenantScope, type InboundCredential, type Principal } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { createEntrance, type Arrival } from '../src/http/enter.js';
import { createRateLimits } from '../src/http/limits.js';

const scope = tenantScope('demo-shop');
const customer = (id: string): Principal => ({ kind: 'customer', id, tenantId: scope.tenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: '2026-12-25T00:00:00.000Z' });

async function door(now = { running: 0, most: 0, unrecorded: 0, asked: 0 }) {
  const clock = createManualClock(Date.parse('2026-12-25T08:00:30.000Z'));
  const limits = { requestBytes: 1, tenantRequestsPerMinute: 1e6, customerRequestsPerMinute: 1e6 };
  const reached: string[] = [];
  const identity = {
    async authenticate(_scope: unknown, credential: InboundCredential, options?: { readonly unrecorded?: boolean }) {
      if (credential.kind === 'none') return { ...customer('anonymous'), authLevel: 'anonymous' };
      now.asked += 1;
      if (options?.unrecorded) now.unrecorded += 1;
      now.most = Math.max(now.most, (now.running += 1));
      await new Promise((resolve) => setImmediate(resolve));
      now.running -= 1;
      const token = credential.kind === 'bearer' ? credential.token.reveal() : '';
      if (token.startsWith('broken')) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the credential could not be checked', { details: { reason: 'check_failed' } });
      if (!token.startsWith('good')) throw new PlatformError(ErrorCodes.UNAUTHENTICATED);
      return customer(token);
    },
    authorize: async () => undefined,
  } as unknown as Identity;
  const rates = createRateLimits({ storage: new MemoryStore({ clock }).storage, crypto: cryptoRegistry, now: () => clock.now(), onLimit: (_scope, limit) => void reached.push(limit) });
  const entrance = createEntrance({ addresses: { client: () => 'a', host: () => 'h' }, identity, platform: {} as never, web: {} as never, rates, refusals: { note: () => undefined, unrecorded: () => 0 }, clock, perAddress: 1e6 });
  const arrival = { scope, address: 'a', limits } as unknown as Arrival;
  const ask = (token?: string): Promise<number> => entrance.admit({ headers: token === undefined ? {} : { authorization: `Bearer ${token}` } } as IncomingMessage, arrival).then(() => 200, (error: { status?: number; code: string }) => error.status ?? ({ unauthenticated: 401, unavailable: 503 }[error.code] ?? 500));
  return { ask, now, reached };
}

test('past the limit a failing token gets 429 and no record more; a valid token and no token are served', async () => {
  const { ask, now, reached } = await door();
  const statuses = [];
  for (let n = 0; n < 40; n += 1) statuses.push(await ask(`bad-${n}`));
  assert.deepEqual([statuses.filter((status) => status === 401).length, statuses.filter((status) => status === 429).length], [30, 10]);
  assert.deepEqual([now.unrecorded, reached], [10, ['sign_in']]);
  assert.deepEqual([await ask('good-1'), await ask(), await ask('good-2'), await ask('bad')], [200, 200, 200, 429]);
});

test('past the limit few tokens of an address are checked at once, and those who wait are served in turn', async () => {
  const { ask, now } = await door();
  for (let n = 0; n < 30; n += 1) await ask(`bad-${n}`);
  now.most = 0;
  const answers = await Promise.all(Array.from({ length: 200 }, (_, n) => ask(n % 50 === 0 ? `good-${n}` : `bad-${n}`)));
  assert.ok(now.most <= 4, `${now.most} at once`);
  assert.deepEqual([answers.filter((status) => status === 200).length, answers.filter((status) => status === 429).length], [4, 196]);
});

test('past the limit the line of an address is bounded: who finds it full is told to come again, and the token is not checked', async () => {
  const { ask, now } = await door();
  for (let n = 0; n < 30; n += 1) await ask(`bad-${n}`);
  const before = now.asked;
  const answers = await Promise.all(Array.from({ length: 5000 }, (_, n) => ask(`bad-${n}`)));
  assert.ok(now.asked - before < 1000, `${now.asked - before} checked`);
  assert.ok(answers.every((status) => status === 429 || status === 503));
});

test('a check that breaks is no failed sign-in: it is answered as unavailable, and the address is not held to have guessed', async () => {
  const { ask, reached } = await door();
  const statuses = [];
  for (let n = 0; n < 40; n += 1) statuses.push(await ask(`broken-${n}`));
  assert.deepEqual([...new Set(statuses)], [503]);
  assert.deepEqual(reached, []);
  assert.deepEqual([await ask('bad'), await ask('good-1')], [401, 200], 'a wrong token after them is the first that failed');
});
