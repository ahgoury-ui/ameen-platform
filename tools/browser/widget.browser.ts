/** The chat on the page of a business, as a customer has it: in a frame of another origin, in both languages, with a mouse and with a keyboard. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Place } from './page.mjs';
import { LANGUAGES, assertSound, browserWorld, keepPicture, type Language } from './world.js';

const world = browserWorld();
// The demo's pack knows its requests by English words; a model that understands Arabic is not part of the demo.
const WORDS = {
  en: { send: 'Send', message: 'Your message', close: 'Close the chat', signIn: 'Sign in as cust-demo', look: 'where is my order DS-20417?', found: /DS-20417/, change: 'cancel order DS-20417', chat: 'Chat' },
  ar: { send: 'إرسال', message: 'رسالتك', close: 'إغلاق المحادثة', signIn: 'الدخول باسم cust-demo', look: 'track DS-20417', found: /DS-20417/, change: 'cancel DS-20417', chat: 'محادثة' },
} as const;

const linesOf = (chat: Place): Promise<number> => chat.evaluate(() => document.querySelectorAll('article.theirs').length);

/** Writes something, sends it with Enter, and waits for the answer. */
async function say(chat: Place, language: Language, text: string): Promise<string> {
  const before = await linesOf(chat);
  await chat.fill({ role: 'textbox', name: WORDS[language].message }, text);
  await chat.press('Enter');
  await answered(chat, before);
  return chat.text('article.theirs:last-of-type');
}
const answered = async (chat: Place, before: number): Promise<unknown> => chat.until('there is an answer', async () => (await linesOf(chat)) > before && chat.evaluate(() => document.querySelector('.working')?.textContent === ''));

for (const language of LANGUAGES) {
  const words = WORDS[language];
  test(`${language}: a customer signs in, looks something up, confirms a change, and reads all of it`, { timeout: 120_000 }, async () => {
    const { page, chat } = await world().customer('demo-shop', language);
    assert.deepEqual(await chat.evaluate(() => [document.documentElement.lang, getComputedStyle(document.body).direction]), [language, language === 'ar' ? 'rtl' : 'ltr']);
    await assertSound(chat, language, `widget-${language}-opened`);
    await page.click({ role: 'button', name: words.signIn });
    await chat.until('the conversation begins again', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));

    assert.match(await say(chat, language, words.look), words.found);
    await assertSound(chat, language, `widget-${language}-looked`);

    const before = await linesOf(chat);
    await say(chat, language, words.change);
    await assertSound(chat, language, `widget-${language}-asked`);
    await chat.click({ role: 'button', within: 'article.theirs:last-of-type .buttons' });
    await answered(chat, before + 1);
    await assertSound(chat, language, `widget-${language}-done`);
    // Whoever pressed a button that is gone goes on writing, and does not begin at the top again.
    assert.notEqual((await chat.focused()).role, 'body', 'the keyboard is nowhere after a yes');

    await say(chat, language, 'averyveryverylongwordthatnobodywritesbutwhichsomebodywillpasteintoachatonedayanyway'.repeat(2));
    await assertSound(chat, language, `widget-${language}-long`);
  });

  test(`${language}: on a phone, and where the person prefers it dark`, { timeout: 60_000 }, async () => {
    const { page, chat } = await world().customer('demo-shop', language, { width: 320, height: 568 });
    await say(chat, language, words.look);
    await assertSound(chat, language, `widget-${language}-phone`);
    assert.deepEqual(await page.evaluate(() => { const { left, right, top, bottom } = document.querySelector('iframe')!.getBoundingClientRect(); return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight; }), true);
    await page.wire.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, chat.session);
    await keepPicture(page, `widget-${language}-dark`);
  });
}

test('the chat is opened, used and closed with the keyboard, and the button has it back', { timeout: 60_000 }, async () => {
  const page = await world().page();
  await page.goto(`${world().site}/demo-shop`);
  await page.find({ role: 'button', name: WORDS.en.chat });
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus());
  await page.press('Enter');
  const chat = await page.frame(/\/widget$/, 'iframe');
  await chat.until('the field has the keyboard', async () => (await chat.focused()).name === WORDS.en.message);
  await chat.until('it can be used', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));
  await chat.type('How long are gift cards valid?');
  await chat.press('Enter');
  await chat.sees('three years');
  assert.equal((await chat.focused()).name, WORDS.en.message, 'one goes on writing');
  await chat.press('Escape');
  await page.until('it is closed', async () => (await page.focused()).name === WORDS.en.chat);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('iframe')!).display), 'none');
  await page.press('Enter');
  await chat.until('it opens again, with what was said', async () => (await chat.focused()).name === WORDS.en.message);
  assert.match(await chat.text(), /three years/);
  assert.deepEqual(page.problems, []);
});
