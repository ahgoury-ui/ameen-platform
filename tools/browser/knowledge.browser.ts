/** From a file to an answer in the chat, and from a picture with its figures compared, by two people in the console as it is. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { plainRows, makePng } from '../../packages/knowledge/tests/make-pictures.js';
import type { Page } from './page.mjs';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, opened, settled, type Language } from './world.js';

const world = browserWorld();
const files = mkdtempSync(join(tmpdir(), 'ameen-files-'));
after(() => rmSync(files, { recursive: true, force: true, maxRetries: 5 }));
const PARKING = {
  en: { file: 'parking.md', text: '# Parking\n\nThe garage under the shop is open until midnight, and the first hour is free.\n', title: 'Parking', question: 'Is the first hour in the garage free?', answer: /first hour is free/ },
  ar: { file: 'parking-ar.md', text: '# المواقف\n\nيفتح المرآب تحت المتجر حتى منتصف الليل، والساعة الأولى مجانية.\n', title: 'المواقف', question: 'متى يفتح المرآب تحت المتجر؟', answer: /منتصف الليل/ },
} as const;
for (const { file, text } of Object.values(PARKING)) writeFileSync(join(files, file), text);
writeFileSync(join(files, 'fees.png'), makePng({ width: 1000, height: 500, rows: plainRows(1000, 500, () => 255) }));

/** Adds a file and waits until it was read. */
async function add(page: Page, language: Language, { id, title, file, locale }: { readonly id: string; readonly title: string; readonly file: string; readonly locale: string }): Promise<void> {
  const texts = TEXTS[language];
  const dialog = 'dialog[open]';
  await goTo(page, language, 's.knowledge');
  await page.click({ role: 'button', name: texts['a.addFile'], within: 'main' });
  await page.fill({ role: 'textbox', name: texts['l.id'], within: dialog }, id);
  await page.fill({ role: 'textbox', name: texts['l.title'], within: dialog }, title);
  await page.fill({ role: 'textbox', name: texts['l.language'], exact: false, within: dialog }, locale);
  await page.upload('file', join(files, file));
  await assertSound(page, language, `knowledge-${language}-${id}-form`);
  await page.click({ role: 'button', name: texts['u.send'], within: dialog });
  await page.click({ role: 'button', name: texts['u.close'], within: dialog });
  // It is read by another process; whoever waits asks again.
  await page.until(`${id} was read`, async () => {
    await page.click({ role: 'link', name: texts['s.models'], within: '.shell > nav' });
    await goTo(page, language, 's.knowledge');
    return page.evaluate((name, waits) => [...document.querySelectorAll('main tbody tr')].some((row) => row.textContent?.includes(name) && row.textContent.includes(waits)), title, texts['v.waits_for_approval']);
  });
}

/** Opens what can be done with one document, and chooses. */
async function choose(page: Page, language: Language, title: string, action: 'a.readText' | 'a.useSource' | 'a.compareFigures'): Promise<void> {
  const texts = TEXTS[language];
  await page.evaluate((name) => { for (const row of document.querySelectorAll('main tbody tr')) if (row.textContent?.includes(name)) for (const one of row.querySelectorAll('details')) one.open = true; }, title);
  await page.click({ role: 'button', name: `${texts[action]}: ${title}`, within: 'main' });
  await opened(page, language);
}

async function askToUse(page: Page, language: Language, title: string): Promise<void> {
  const texts = TEXTS[language];
  await choose(page, language, title, 'a.useSource');
  await page.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'for customers');
  await assertSound(page, language, `knowledge-${language}-use`);
  await page.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
  await page.sees(texts['u.waits'], 'dialog[open]');
  await page.click({ role: 'button', name: texts['u.close'], within: 'dialog[open]' });
}

for (const language of LANGUAGES) {
  test(`${language}: a document is added, read, asked for, agreed to by a second person, and answers a customer`, { timeout: 120_000 }, async () => {
    const [{ file, title, question, answer }, texts] = [PARKING[language], TEXTS[language]];
    const page = await world().staff('demo-shop', 'demo-business', language);
    await add(page, language, { id: `parking-${language}`, title, file, locale: language });
    await choose(page, language, title, 'a.readText');
    await page.sees(answer, 'dialog[open]');
    await assertSound(page, language, `knowledge-${language}-text`);
    await page.press('Escape');
    await askToUse(page, language, title);
    await agreeAndApply(world(), language, { maker: page, where: 'demo-shop', checker: 'demo-risk', look: async (second) => {
      await second.sees(answer, 'dialog[open]');
      await assertSound(second, language, `knowledge-${language}-decide`);
    } });

    await goTo(page, language, 's.knowledge');
    await page.click({ role: 'button', name: texts['a.tryQuestion'], within: 'main' });
    await page.fill({ role: 'textbox', name: texts['l.question'], within: 'dialog[open]' }, question);
    await page.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
    await page.sees(answer, 'dialog[open]');
    await assertSound(page, language, `knowledge-${language}-try`);

    const { chat } = await world().customer('demo-shop', language);
    await chat.type(question);
    await chat.press('Enter');
    await chat.sees(answer);
    await assertSound(chat, language, `knowledge-${language}-answer`);
  });

  test(`${language}: the figures of a picture are compared beside it before anybody can ask to use it`, { timeout: 120_000 }, async () => {
    const texts = TEXTS[language];
    const [id, title] = [`fees-${language}`, `Fees ${language}`];
    const page = await world().staff('demo-shop', 'demo-business', language);
    await add(page, language, { id, title, file: 'fees.png', locale: 'en' });
    assert.equal(await page.evaluate((name) => [...document.querySelectorAll('main button')].some((one) => one.getAttribute('aria-label') === name), `${texts['a.useSource']}: ${title}`), false, 'not to be asked for yet');
    await choose(page, language, title, 'a.compareFigures');
    await page.until('both figures are shown with their places', () => page.evaluate(() => document.querySelectorAll('dialog[open] canvas.close-up').length === 2));
    await assertSound(page, language, `compare-${language}`);
    const drawn = await page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>('dialog[open] canvas')].map((one) => { const { data } = one.getContext('2d')!.getImageData(0, 0, one.width, one.height); return data.some((value, at) => at % 4 === 0 && value !== 255); }));
    assert.ok(drawn.length >= 2 && drawn.every(Boolean), `the frames are drawn: ${drawn.join()}`);
    await page.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
    await page.sees(texts['e.figures'], 'dialog[open]');
    await page.click({ role: 'radio', name: texts['u.figureRight'], within: 'dialog[open]', nth: 0 });
    await page.click({ role: 'radio', name: texts['u.figureWrong'], within: 'dialog[open]', nth: 1 });
    await page.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
    await page.click({ role: 'button', name: texts['u.close'], within: 'dialog[open]' });
    await settled(page, language);
    await choose(page, language, title, 'a.readText');
    await page.sees(/Gift wrapping costs 30 riyals/, 'dialog[open]');
    await page.until('the page is beside its text', () => page.evaluate(() => document.querySelector('dialog[open] canvas.scan') !== null));
    assert.doesNotMatch(await page.text('dialog[open]'), /costs 15/);
    await assertSound(page, language, `compared-${language}`);
    await page.resize(400, 900);
    await assertSound(page, language, `compared-${language}-narrow`);
    await page.resize(1280, 900);
    await page.press('Escape');
    await askToUse(page, language, title);
  });
}
