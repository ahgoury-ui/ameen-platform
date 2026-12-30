/** The screens about language models: how one is given up, named and examined by the operator, and the limits a tenant sets. */
import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';
import { modelWorld } from '../tests/model-routes.js';
import { LANGUAGES, PLATFORM, TEXTS, assertSound, browserWorld, goTo, send, opened, settled } from './world.js';

const world = browserWorld(() => (({ config, fetcher }) => ({ config, fetcher }))(modelWorld({ after } as unknown as TestContext)));

test('the operator gives a model up, names it as a new one, has it examined, and reads the report in both languages', { timeout: 240_000 }, async () => {
  const page = await world().staff(PLATFORM, 'demo-owner', 'en');
  const texts = TEXTS.en;
  await goTo(page, 'en', 's.models');
  // Both were there when the deployment began. The second one is given up, to be brought in as a new one is.
  const takeBack = async (): Promise<void> => {
    await page.click({ role: 'button', name: texts['a.takeBackModel'], exact: false, within: 'main tbody tr', containing: 'next-model' });
    await opened(page, 'en');
    await page.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'another one comes');
    await assertSound(page, 'en', 'models-take-back');
    await send(page, 'en');
    await settled(page, 'en');
  };
  await takeBack();
  await page.click({ role: 'button', name: texts['a.registerModel'], within: 'main' });
  await page.fill({ role: 'textbox', name: texts['l.route'], within: 'dialog[open]' }, 'next');
  await page.fill({ role: 'textbox', name: texts['l.replaces'], exact: false, within: 'dialog[open]' }, 'now');
  await page.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'it costs less');
  await assertSound(page, 'en', 'models-register');
  await send(page, 'en');
  await page.sees(texts['v.registered'], 'main tbody');
  await page.click({ role: 'button', name: texts['a.checkModel'], exact: false, within: 'main tbody tr', containing: texts['v.registered'] });
  await opened(page, 'en');
  await page.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'before anybody meets it');
  await send(page, 'en');
  const ended = `${texts['v.checked']}|${texts['v.rejected']}`;
  for (const deadline = Date.now() + 150_000; ; await new Promise((resolve) => setTimeout(resolve, 1000))) {
    await goTo(page, 'en', 's.overview');
    await goTo(page, 'en', 's.models');
    if (new RegExp(ended).test(await page.text('main tbody'))) break;
    assert.ok(Date.now() < deadline, 'the examination did not end');
  }
  await assertSound(page, 'en', 'models-examined');
  for (const language of LANGUAGES) {
    await page.choose({ within: '.language' }, language);
    await settled(page, language);
    await page.evaluate(() => { for (const one of document.querySelectorAll('main details')) (one as HTMLDetailsElement).open = true; });
    await assertSound(page, language, `models-${language}`);
    await page.click({ role: 'button', name: TEXTS[language]['a.modelReport'], exact: false, within: 'main' });
    await opened(page, language);
    await assertSound(page, language, `models-report-${language}`);
    await page.press('Escape');
  }
});

for (const language of LANGUAGES) {
  test(`${language}: a tenant tightens its limits, and what cannot be read as limits is said beside the field`, { timeout: 60_000 }, async () => {
    const texts = TEXTS[language];
    const page = await world().staff('demo-shop', 'demo-admin', language);
    await goTo(page, language, 's.models');
    await page.click({ role: 'button', name: texts['a.setLimits'], within: 'main' });
    await page.fill({ role: 'textbox', name: texts['l.limits'], within: 'dialog[open]' }, '{ "allowedRoutes": ');
    await page.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'one route is enough');
    await page.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
    await page.sees(texts['e.json'], 'dialog[open]');
    await assertSound(page, language, `limits-${language}-wrong`);
    await page.fill({ role: 'textbox', name: texts['l.limits'], within: 'dialog[open]' }, '{ "allowedRoutes": ["now"], "budgets": "unlimited" }');
    await send(page, language);
    await page.sees('"now"', 'main');
    await assertSound(page, language, `limits-${language}`);
  });
}
