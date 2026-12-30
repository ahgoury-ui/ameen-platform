/** Rules are written in rows, tried on what customers really asked for, and approved by a second person who sees the effect first; in both languages. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from './page.mjs';
import { TEXTS, agreeAndApply, assertSound, browserWorld, goTo, settled, type Language } from './world.js';

const world = browserWorld();
const ROW = 'details.rule[open]';
/** The Arabic one is first: what it makes of tracking an order is then what the English one changes. */
const WRITTEN: readonly (readonly [Language, { readonly id: string; readonly effect: string; readonly before: string }])[] = [
  ['ar', { id: 'tracking-by-staff', effect: 'escalate', before: 'allow' }],
  ['en', { id: 'no-tracking', effect: 'deny', before: 'escalate' }],
];

/** A customer who signed in asks where an order is. */
async function asksForAnOrder(times: number): Promise<void> {
  const { page: shop, chat } = await world().customer('demo-shop', 'en');
  await shop.click({ role: 'button', name: /cust-demo/ });
  for (let index = 0; index < times; index += 1) {
    await chat.until('one can write', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));
    await chat.fill({ role: 'textbox', within: '.write' }, 'where is my order DS-20417?');
    await chat.press('Enter');
    await chat.until('an answer', () => chat.evaluate((count) => document.querySelectorAll('article.theirs').length === count, index + 1));
  }
}

/** What the view of the effect says, by its words. */
const figures = (page: Page, within: string): Promise<Record<string, string>> => page.evaluate((selector) => Object.fromEntries([...document.querySelectorAll(`${selector} .effect dl.facts > div`)].map((one) => [one.querySelector('dt')?.textContent ?? '', one.querySelector('dd')?.textContent ?? ''])), within);

for (const [language, { id, effect, before }] of WRITTEN) {
  test(`${language}: a rule is written, corrected at its row, tried on past requests and approved with its effect in sight`, { timeout: 180_000 }, async () => {
    const texts = TEXTS[language];
    await asksForAnOrder(2);
    const page = await world().staff('demo-shop', 'demo-risk', language);
    await goTo(page, language, 's.policies');
    const number = (value: number): string => new Intl.NumberFormat(language).format(value);
    const press = (name: string): Promise<unknown> => page.click({ role: 'button', name, within: '.rules' });
    await press(texts['r.addRule']);
    await page.fill({ role: 'textbox', name: texts['r.id'], within: ROW }, id);
    await page.choose({ name: texts['r.effectOf'], within: ROW }, effect);
    await press(texts['r.check']);
    await page.sees('when.value', `${ROW} .problem`);
    await assertSound(page, language, `rules-${language}-wrong`);
    await page.fill({ role: 'textbox', name: `${texts['r.value']} (1)`, within: ROW }, 'orders.track_order');

    // The JSON and the rows are the same rules.
    await press(texts['r.asJson']);
    await page.until('the rule is in the JSON', () => page.evaluate((name) => document.querySelector<HTMLTextAreaElement>('.rules textarea')?.value.includes(`"id": "${name}"`), id));
    await assertSound(page, language, `rules-${language}-json`);
    await press(texts['r.asRows']);
    await page.sees(id, '.rules');

    await press(texts['r.make']);
    await page.sees(texts['r.whatDiffers'], '.rules .effect');
    const seen = await figures(page, '.rules');
    assert.equal(seen[texts['r.unknown']], number(0));
    assert.notEqual(seen[texts['r.different']], number(0));
    assert.match(await page.text('.rules .effect table'), new RegExp(`${texts[`v.${before}` as 'v.allow']}[^]*${texts[`v.${effect}` as 'v.deny']}[^]*${id}`));
    await assertSound(page, language, `rules-${language}-effect`);
    await page.resize(400, 900);
    await assertSound(page, language, `rules-${language}-narrow`);
    await page.resize(1280, 900);

    await press(texts['r.store']);
    await page.sees(texts['r.storedAs'], '.rules');
    await page.fill({ role: 'textbox', name: texts['l.reason'], within: '.rules' }, 'the parcel service is changing');
    await press(texts['a.activateRules']);
    await page.sees(texts['u.waits'], '.rules');
    // The approver sees the same effect with the change.
    await agreeAndApply(world(), language, { maker: page, where: 'demo-shop', checker: 'demo-admin', look: async (second) => {
      assert.deepEqual(await figures(second, 'dialog[open]'), seen);
      await assertSound(second, language, `rules-${language}-decide`);
    } });
    await settled(page, language);
  });
}

test('an approver who finds no effect with the change makes it there, and cannot approve before', { timeout: 120_000 }, async () => {
  const texts = TEXTS.en;
  await asksForAnOrder(1);
  const page = await world().staff('demo-shop', 'demo-risk', 'en');
  await goTo(page, 'en', 's.policies');
  await page.click({ role: 'button', name: texts['r.addRule'], within: '.rules' });
  await page.fill({ role: 'textbox', name: texts['r.id'], within: ROW }, 'no-invoices');
  await page.fill({ role: 'textbox', name: `${texts['r.value']} (1)`, within: ROW }, 'orders.get_invoice');
  await page.click({ role: 'button', name: texts['r.store'], within: '.rules' });
  await page.sees(texts['r.storedAs'], '.rules');
  await page.fill({ role: 'textbox', name: texts['l.reason'], within: '.rules' }, 'nobody looked');
  await page.click({ role: 'button', name: texts['a.activateRules'], within: '.rules' });
  await page.sees(texts['u.waits'], '.rules');

  const second = await world().staff('demo-shop', 'demo-admin', 'en');
  await goTo(second, 'en', 's.approvals');
  await second.click({ role: 'button', name: `${texts['a.decide']}:`, exact: false, within: 'main' });
  await settled(second, 'en');
  await second.sees(texts['r.missing'], 'dialog[open]');
  await second.choose({ name: texts['l.approve'], within: 'dialog[open]' }, 'yes');
  await second.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
  await second.sees(texts['e.effect_missing'], 'dialog[open] .problem');
  await second.click({ role: 'button', name: texts['r.make'], within: 'dialog[open]' });
  await second.sees(texts['r.pastOnly'], 'dialog[open]');
  assert.equal((await figures(second, 'dialog[open]'))[texts['r.different']], '0', 'nobody asked for an invoice');
  await second.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
  await second.sees(texts['u.done'], 'dialog[open]');
});
