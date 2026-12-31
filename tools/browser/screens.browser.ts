/** Every section of the consoles and every form in them, in both languages, on a wide and on a narrow screen: nothing cut off, on top of something else or the wrong way round, and all of it for a keyboard. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from './page.mjs';
import { LANGUAGES, PLATFORM, TEXTS, assertSound, browserWorld, goTo, keepPicture, opened, settled, type Language } from './world.js';

const world = browserWorld();
const VISITS = [['demo-shop', 'demo-admin'], ['demo-shop', 'demo-auditor'], [PLATFORM, 'demo-owner']] as const;
const WIDE = 1280;
const NARROW = 400;

const linksOf = (page: Page): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('.shell > nav a')].map((one) => one.textContent ?? ''));

for (const [where, who] of VISITS) {
  for (const language of LANGUAGES) {
    test(`${where} ${who} ${language}: every section can be read`, { timeout: 120_000 }, async () => {
      const page = await world().staff(where, who, language);
      const titles = await linksOf(page);
      assert.ok(titles.length > 5, titles.join());
      const faults: string[] = [];
      for (const title of titles) {
        await page.click({ role: 'link', name: title, within: '.shell > nav' });
        await page.sees(title, 'main h1');
        await settled(page, language);
        for (const width of [WIDE, NARROW]) {
          await page.resize(width, 900);
          const name = `${where}-${who}-${language}-${titles.indexOf(title)}-${width}`;
          await keepPicture(page, name);
          faults.push(...(await page.faults({ rightToLeft: language === 'ar' })).map((fault) => `${title} (${width}): ${fault}`));
        }
        await page.resize(WIDE, 900);
      }
      assert.deepEqual([...faults, ...page.problems], []);
    });
  }
}

/** The buttons that open a form: those of each list or panel, and those of the first row of each list. */
const buttonsOf = (page: Page): Promise<string[]> => page.evaluate(() => {
  for (const one of document.querySelectorAll('main details')) (one as HTMLDetailsElement).open = true;
  return [...document.querySelectorAll('main .tools button, main tbody tr:first-child .row-actions button')].map((one) => one.getAttribute('aria-label') ?? one.textContent ?? '');
});

async function formsOf(page: Page, language: Language, title: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of new Set(await buttonsOf(page))) {
    await page.click({ role: 'button', name, within: 'main' });
    await opened(page, language);
    await keepPicture(page, `form-${language}-${title}-${name.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)}`);
    found.push(...(await page.faults({ rightToLeft: language === 'ar' })).map((fault) => `${title} / ${name}: ${fault}`));
    if (!(await page.focused()).seen) found.push(`${title} / ${name}: nothing in the form has the keyboard`);
    await page.press('Escape');
    await page.until(`${name} is closed`, () => page.evaluate(() => document.querySelector('dialog[open]') === null));
    await settled(page, language);
    const { name: focused } = await page.focused();
    if (focused !== name) found.push(`${title} / ${name}: closed, and the keyboard is at "${focused.slice(0, 60)}"`);
    await buttonsOf(page);
  }
  return found;
}

for (const [where, who] of [['demo-shop', 'demo-admin'], [PLATFORM, 'demo-owner']] as const) {
  for (const language of LANGUAGES) {
    test(`${where} ${language}: every form opens, can be read, closes with Escape and gives the keyboard back`, { timeout: 180_000 }, async () => {
      const page = await world().staff(where, who, language);
      const faults: string[] = [];
      for (const title of await linksOf(page)) {
        await page.click({ role: 'link', name: title, within: '.shell > nav' });
        await page.sees(title, 'main h1');
        await settled(page, language);
        faults.push(...(await formsOf(page, language, title)));
      }
      assert.deepEqual([...faults, ...page.problems], []);
    });
  }
}

test('the console is gone through with the keyboard alone', { timeout: 60_000 }, async () => {
  const [texts, page] = [TEXTS.en, await world().staff('demo-shop', 'demo-admin')];
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.press('Tab');
  assert.deepEqual(await page.focused(), { role: 'link', name: texts['u.skip'], seen: true });
  await page.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'main');
  // From the menu to another section: whoever chose it is at its heading.
  await page.evaluate(() => (document.querySelector('nav a[aria-current]') as HTMLElement).focus());
  await page.press('Tab');
  assert.equal((await page.focused()).name, texts['s.approvals']);
  await page.press('Enter');
  await page.until('the heading has the keyboard', async () => (await page.focused()).name === texts['s.approvals'] && (await page.focused()).role === 'heading');
  await assertSound(page, 'en', 'keyboard');

  // Everything is reached in the order it is read, is seen, says its name, and shows that it has the keyboard.
  await goTo(page, 'en', 's.models');
  const steps = await page.evaluate(() => document.querySelectorAll('main button, main a[href], main select, main input, main summary, main [tabindex="0"]').length);
  assert.ok(steps > 0);
  let last = -1;
  for (let step = 0; step < steps; step += 1) {
    await page.press('Tab');
    const [{ name, seen }, { place, outline }] = [await page.focused(), await page.evaluate(() => ({ place: [...document.querySelectorAll('main *')].indexOf(document.activeElement as Element), outline: getComputedStyle(document.activeElement as Element).outlineStyle }))];
    assert.ok(seen && name !== '' && outline !== 'none' && place > last, `${step}: ${name} ${outline} ${place} after ${last}`);
    last = place;
  }
});

test('a form keeps the keyboard inside, says what is missing, and takes whoever sends it there', { timeout: 60_000 }, async () => {
  const [texts, page] = [TEXTS.ar, await world().staff('demo-shop', 'demo-admin', 'ar')];
  await goTo(page, 'ar', 's.knowledge');
  await page.click({ role: 'button', name: texts['a.addFile'], within: 'main' });
  await page.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
  await page.sees(texts['e.fix'], 'dialog[open]');
  assert.equal((await page.focused()).name.includes(texts['l.id']), true);
  await assertSound(page, 'ar', 'form-with-mistakes');
  for (let step = 0; step < 14; step += 1) {
    await page.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement === document.body || document.querySelector('dialog[open]')?.contains(document.activeElement)), true);
  }
});
