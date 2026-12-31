/** A workflow of the tenant's own, from the change that puts it in force to its end: the customer in the chat, and staff who decide on what they see, report and look back, in both languages. */
import { test } from 'node:test';
import { PRAISE, adding } from '../tests/workflow-kit.js';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, opened, send, settled } from './world.js';

const world = browserWorld();
const WORDS = 'You are the best shop in town';

test('the tenant writes the workflow, and a second person puts it in force', { timeout: 120_000 }, async () => {
  const texts = TEXTS.en;
  const maker = await world().staff('demo-shop', 'demo-admin');
  await goTo(maker, 'en', 's.packs');
  await maker.click({ role: 'button', name: texts['a.changeOverlay'], within: 'main' });
  await opened(maker, 'en');
  await maker.fill({ role: 'textbox', name: texts['l.overlay'], within: 'dialog[open]' }, JSON.stringify(adding(PRAISE)['overlay']));
  await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'customers like to say it');
  await send(maker, 'en', 'u.waits');
  await agreeAndApply(world(), 'en', { maker, where: 'demo-shop', checker: 'demo-risk' });
});

for (const language of LANGUAGES) {
  test(`${language}: a customer asks, staff decide on exactly those words, report what happened, and find the workflow ended`, { timeout: 180_000 }, async () => {
    const texts = TEXTS[language];
    const { page: shop, chat } = await world().customer('demo-shop', 'en');
    await shop.click({ role: 'button', name: /cust-demo/ });
    for (const [index, text] of ['praise for the shop', WORDS, 'yes'].entries()) {
      await chat.until('one can write', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));
      await chat.fill({ role: 'textbox', within: '.write' }, text);
      await chat.press('Enter');
      await chat.until('an answer', () => chat.evaluate((count) => document.querySelectorAll('article.theirs').length === count, index + 1));
    }

    const page = await world().staff('demo-shop', 'demo-operations', language);
    await page.sees(texts['s.runsWaiting'], 'main');
    await goTo(page, language, 's.workflows');
    await assertSound(page, language, `workflows-${language}`);
    await page.click({ role: 'button', name: `${texts['a.decide']}: ${PRAISE.title[language]}`, within: 'main' });
    await opened(page, language);
    await page.sees(WORDS, 'dialog[open]');
    await page.sees(texts['h.decideRun'], 'dialog[open]');
    await assertSound(page, language, `workflows-decide-${language}`);
    await page.choose({ name: texts['l.approve'], within: 'dialog[open]' }, 'yes');
    await send(page, language);
    await settled(page, language);

    // The worker goes on with it in its own time: the section is read again until it has.
    const again = async (what: string, there: () => boolean | Promise<boolean>): Promise<void> => void (await page.until(what, async () => {
      await goTo(page, language, 's.overview');
      await goTo(page, language, 's.workflows');
      return there();
    }));
    const report = `${texts['a.reportEvent']}: ${PRAISE.title[language]}`;
    await again('it waits for the event', () => page.evaluate((name) => [...document.querySelectorAll('main button')].some((one) => one.getAttribute('aria-label') === name), report));
    await page.click({ role: 'button', name: report, within: 'main' });
    await opened(page, language);
    await assertSound(page, language, `workflows-report-${language}`);
    await send(page, language);
    const ended = LANGUAGES.indexOf(language) + 1;
    await again('it has ended', () => page.evaluate((count) => document.querySelectorAll('main .state-completed').length === count, ended));
    await assertSound(page, language, `workflows-ended-${language}`);
  });
}
