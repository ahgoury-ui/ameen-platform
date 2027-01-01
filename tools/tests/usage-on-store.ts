/** The count, the plans and the invoices on a real database, with their documents sealed as a server seals them: what is asked of them there, and by how many servers. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalKeyService, memoryKeyVault } from '@ameen/kernel';
import type { SealingOptions } from '@ameen/store';
import { FEBRUARY, HOUR, SHOP, checkedPlan, office } from '../../packages/control-plane/tests/metering-kit.js';
import { stopAtEveryWrite, twoAtOnce, type Open } from '../../packages/control-plane/tests/metering-moments.js';
import { SEALING_PLAN } from '../../packages/server/src/keys/plan.js';

/** Of a new, empty database: two stores on it, as two servers have it open. */
export type OpenSealed = (sealing: SealingOptions) => ReturnType<Open>;

export function usageOnStore(name: string, openSealed: OpenSealed, every = 1): void {
  const open: Open = () => openSealed({ keys: createLocalKeyService(memoryKeyVault()), plan: SEALING_PLAN });

  for (const how of ['before', 'after'] as const) {
    test(`on ${name} a server that stops at a write of closing a month and sending its invoice, ${how} it was written: another goes on, and nothing is twice or lost`, { timeout: 15 * 60_000 }, () => stopAtEveryWrite(how, open, every));
  }

  test(`on ${name} two servers close the same month and send the same invoice while customers go on`, { timeout: 5 * 60_000 }, async () => {
    for (let shift = 0; shift < 4; shift += 1) await twoAtOnce(shift, open);
  });

  test(`on ${name} two servers give a notice once, and invoices go when their time is over`, { timeout: 5 * 60_000 }, async () => {
    const at = await office(await open());
    await at.plan(checkedPlan({ measures: { turns: { included: 1, above: 'stop' } } }), '2027-01');
    await at.turn('t-1');
    const asked = await Promise.all([1, 2, 3, 4].map(() => at.server().inside(({ limiter }) => limiter.turn(SHOP, { newConversation: false }))));
    assert.deepEqual(asked, ['turns', 'turns', 'turns', 'turns']);
    assert.equal((await at.records()).filter(({ body }) => body['type'] === 'metering.limit.reached').length, 1);
    at.time.now = FEBRUARY;
    await at.server().usage.tend();
    assert.equal((await at.invoices()).length, 1);
    at.keepsMonths = 12;
    at.time.now = Date.parse('2028-02-01T00:00:00.000Z') - HOUR;
    await at.passed();
    await at.server().usage.invoices.sweep();
    assert.equal((await at.invoices()).length, 1);
    at.time.now += 2 * HOUR;
    await at.passed();
    await Promise.all([at.server().usage.invoices.sweep(), at.server().usage.invoices.sweep()]);
    assert.deepEqual([(await at.invoices()).length, (await at.onPlatform('billing.invoice.removed')).length], [0, 1]);
  });
}
