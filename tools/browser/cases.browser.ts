/** Staff who answer customers, in the console: the queues with what is kept for them, and one request from its place in the list to its end, in both languages. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEEPS } from '@ameen/agent-runtime';
import type { Page, Place } from './page.mjs';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, opened, send, settled, type Language } from './world.js';

const world = browserWorld();
const SHOP = 'demo-shop';
const ASKS = { en: 'I want to speak to a person', ar: 'أريد التحدث مع موظف' } as const;
const MESSAGE = { en: 'Your message', ar: 'رسالتك' } as const;

async function write(chat: Place, language: Language, text: string): Promise<void> {
  await chat.until('one can write', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));
  await chat.fill({ role: 'textbox', name: MESSAGE[language] }, text);
  await chat.press('Enter');
}
const has = (place: Place, text: string): Promise<boolean> => place.evaluate((words) => document.body.textContent?.includes(words) === true, text);
/** The button of a request by its name, in the view of it. */
const press = (page: Page, name: string): Promise<unknown> => page.click({ role: 'button', name, within: '.case' });

test('queues begin with what is kept for them in words, before whoever asks and whoever decides', { timeout: 120_000 }, async () => {
  const texts = TEXTS.en;
  const maker = await world().staff(SHOP, 'demo-admin');
  await goTo(maker, 'en', 's.handoff');
  await maker.click({ role: 'button', name: texts['y.changeQueues'], within: 'main' });
  await opened(maker, 'en');
  assert.ok(await has(maker, String(KEEPS['en'])));
  await assertSound(maker, 'en', 'handoff-change');
  await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'people answer from now on');
  await send(maker, 'en', 'u.waits');
  const checker = await world().staff(SHOP, 'demo-privacy', 'ar');
  await goTo(checker, 'ar', 's.approvals');
  await checker.click({ role: 'button', name: `${TEXTS.ar['a.look']}:`, exact: false, within: 'main' });
  await opened(checker, 'ar');
  await checker.until('what is kept is said', () => has(checker, String(KEEPS['ar'])));
  await assertSound(checker, 'ar', 'handoff-look');
  await agreeAndApply(world(), 'en', { maker, where: SHOP, checker: 'demo-privacy' });
});

for (const language of LANGUAGES) {
  const texts = TEXTS[language];
  test(`${language}: somebody sees a request come, takes it, answers, hears the customer and ends it`, { timeout: 240_000 }, async () => {
    const page = await world().staff(SHOP, 'demo-desk', language);
    await goTo(page, language, 's.cases');
    const { chat } = await world().customer(SHOP, language);
    await write(chat, language, ASKS[language]);
    await chat.until('the request waits', () => chat.evaluate(() => document.querySelector('.people')?.getAttribute('data-state') === 'waiting'));
    await page.until('the list shows it without being asked', () => page.evaluate((name) => [...document.querySelectorAll('main .panel:first-of-type button')].some((one) => one.textContent === name), texts['y.open']), 45_000);
    await settled(page, language);
    await assertSound(page, language, `cases-list-${language}`);
    await page.click({ role: 'button', name: `${texts['y.open']}:`, exact: false, within: 'main .panel:first-of-type' });
    await page.until('it is open', () => has(page, texts['y.notYours']));
    assert.equal(await has(page, ASKS[language]), false, 'nobody reads it before they have it');
    await assertSound(page, language, `cases-waits-${language}`);

    await press(page, texts['y.take']);
    await page.until('what was said is there', () => has(page, ASKS[language]));
    assert.match((await page.focused()).name, new RegExp(texts['y.one']), 'the button is gone, and the keyboard is at the beginning');
    const field = { role: 'textbox', name: texts['y.yourAnswer'], within: '.case' } as const;
    await page.fill(field, 'Write to help@elsewhere.example');
    await press(page, texts['y.send']);
    await page.until('it is asked whether it belongs here', () => has(page, texts['y.heldBelongs']));
    assert.equal(await has(chat, 'elsewhere.example'), false);
    await assertSound(page, language, `cases-held-${language}`);
    await press(page, texts['y.belongsSend']);
    await page.until('it went', () => page.evaluate(() => document.querySelector('.case textarea')?.textContent === '' && document.querySelector('.case-talk .mine') !== null));
    await chat.until('the customer has it', () => has(chat, 'elsewhere.example'), 40_000);

    await page.fill(field, 'half a sen');
    await write(chat, language, 'Do you wrap gifts?');
    await page.until('the page shows it by itself', () => has(page, 'Do you wrap gifts?'), 30_000);
    assert.equal(await page.evaluate(() => { const talk = document.querySelector('.case-talk')!; return talk.scrollTop + talk.clientHeight >= talk.scrollHeight - 1; }), true, 'the last words are in sight');
    assert.equal(await page.evaluate(() => document.querySelector<HTMLTextAreaElement>('.case textarea')?.value), 'half a sen', 'what is being written stays');
    await page.fill(field, '');
    await press(page, texts['y.suggest']);
    await page.until('there is an answer to it', () => page.evaluate((none) => document.querySelector('.offers') !== null || [...document.querySelectorAll('.case p')].some((one) => one.textContent === none), texts['y.noSuggestion']));
    await assertSound(page, language, `cases-mine-${language}`);

    await press(page, texts['a.note']);
    await opened(page, language);
    await page.sees(texts['y.noteHint'], 'dialog[open]');
    await page.fill({ role: 'textbox', name: texts['l.note'], within: 'dialog[open]' }, 'asked about gifts');
    await send(page, language);
    await page.until('the note is there', () => has(page, 'asked about gifts'));
    await press(page, texts['y.end']);
    await opened(page, language);
    await page.choose({ name: texts['y.endAs'], within: 'dialog[open]' }, 'solved');
    await send(page, language);
    await page.until('it has ended', () => page.evaluate(() => document.querySelector('.case .state-closed') !== null && document.querySelector('.case textarea') === null));
    await chat.until('the customer goes on with the assistant', () => chat.evaluate(() => document.querySelector('.people')?.getAttribute('data-state') !== 'taken'), 40_000);
    await page.click({ role: 'button', name: texts['y.back'], within: '.case' });
    await settled(page, language, 's.cases');
    assert.deepEqual(page.problems, []);
  });
}

test('an auditor reads that there was a request, and not what was in it; on a phone all of it has room', { timeout: 90_000 }, async () => {
  const page = await world().staff(SHOP, 'demo-auditor', 'en', { width: 400, height: 800 });
  await goTo(page, 'en', 's.cases');
  await page.click({ role: 'button', name: `${TEXTS.en['y.open']}:`, exact: false, within: 'main' });
  await page.until('it is open', () => has(page, TEXTS.en['y.notYours']));
  assert.deepEqual([await has(page, 'elsewhere.example'), await has(page, 'asked about gifts'), await page.evaluate(() => document.querySelectorAll('.case-acts button').length)], [false, false, 0]);
  await assertSound(page, 'en', 'cases-auditor-phone');
});
