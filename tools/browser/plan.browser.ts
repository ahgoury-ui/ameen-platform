/** The plan and the use of a tenant, and the plans and invoices of the operator, as each reads them in either language. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isoTimestamp, platformScope, tenantScope, withTenant, type Tenant, type TenantId } from '@ameen/kernel';
import { PLAN, monthOf } from '../tests/usage-kit.js';
import { LANGUAGES, PLATFORM, TEXTS, assertSound, browserWorld, goTo } from './world.js';

/** What is tried here lasts a few minutes and is all in one month. When this one is nearly over, the server is in the next one: 40 minutes ahead, which is less than a sign-in lasts. */
const AHEAD = monthOf(Date.now()) === monthOf(Date.now() + 30 * 60_000) ? 0 : 40 * 60_000;
const world = browserWorld(() => ({ clock: { now: () => Date.now() + AHEAD } }));
const SHOP = tenantScope('demo-shop');

test('a customer writes, and the tenant has a plan of which one turn is included', { timeout: 60_000 }, async () => {
  const { chat } = await world().customer('demo-shop', 'en');
  await chat.fill({ role: 'textbox', name: 'Your message' }, 'hello');
  await chat.press('Enter');
  await chat.until('it is answered', () => chat.evaluate(() => document.querySelectorAll('article.theirs').length >= 1 && document.querySelector('.working')?.textContent === ''));
  const { store, trust, metering, clock } = world().modules;
  const tenant = (await store.platform.tenants.get(platformScope(), SHOP.tenantId as TenantId))?.tenant as Tenant;
  const data = { from: monthOf(clock.now()), plan: { ...PLAN, version: 1, measures: { turns: { included: 1, above: 'stop' } } }, over: 0 };
  await withTenant(tenant, async () => {
    await trust.ledger.append(SHOP, { type: 'metering.plan.set', actor: { kind: 'system', id: 'test' }, subject: 'settings:plan', data, occurredAt: isoTimestamp(clock) });
    await metering.tend(SHOP, clock.now());
  });
});

for (const language of LANGUAGES) {
  test(`${language}: a tenant reads its plan, what is used up, and nothing of what models cost`, { timeout: 60_000 }, async () => {
    const texts = TEXTS[language];
    const page = await world().staff('demo-shop', 'demo-business', language);
    await goTo(page, language, 's.plan');
    for (const words of [PLAN['title'] as Record<string, string>].map((title) => title[language] as string).concat(texts['v.reached'], texts['v.stop'], texts['v.web'], '100')) await page.sees(words, 'main');
    assert.doesNotMatch(await page.text('main'), new RegExp(texts['l.tokens']));
    await assertSound(page, language, `plan-${language}`);
  });

  test(`${language}: the operator reads the use of every tenant and gives a plan over what is there`, { timeout: 60_000 }, async () => {
    const texts = TEXTS[language];
    const page = await world().staff(PLATFORM, 'demo-owner', language);
    await goTo(page, language, 's.billing');
    await page.sees('harbour', 'main');
    await assertSound(page, language, `billing-${language}`);
    await page.click({ role: 'button', name: texts['a.addPlan'], within: 'main' });
    await page.sees(texts['h.addPlan'], 'dialog[open]');
    await assertSound(page, language, `billing-${language}-add`);
  });
}
