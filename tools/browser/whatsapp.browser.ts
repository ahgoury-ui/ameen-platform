/** The WhatsApp channel as people see it: the telephone of the demo with the sign-in of a customer, and the section of the console where two people turn it on and one turns it off. In either language. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from './page.mjs';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, send, type Language } from './world.js';

const world = browserWorld(() => ({ whatsapp: true }));
const OFF = { en: 'demo-hotel', ar: 'demo-clinic' } as const;
// Without a model the requests about orders are understood in English only; an answer is in the language of the last message, and so are the pages of the sign-in.
const WORDS = {
  en: { write: 'Your message', send: 'Send', hours: 'What are your opening hours?', order: 'Where is my order DS-20417?', cancel: 'Cancel order DS-20417' },
  ar: { write: 'رسالتك', send: 'إرسال', hours: 'ما هي ساعات العمل؟', order: 'where is my order DS-20417', cancel: 'cancel order DS-20417' },
} as const;

/** Writes on the telephone and waits until something came back. */
async function say(phone: Page, language: Language, text: string): Promise<void> {
  const count = (): Promise<number> => phone.evaluate(() => document.querySelectorAll('#talk .one:not(.mine)').length);
  const before = await count();
  await phone.fill({ role: 'textbox', name: WORDS[language].write }, text);
  await phone.click({ role: 'button', name: WORDS[language].send });
  await phone.until('an answer came', async () => (await count()) > before);
}

for (const language of LANGUAGES) {
  test(`${language}: a customer writes on the telephone, opens the link, signs in, types the digits and confirms with a button`, { timeout: 180_000 }, async () => {
    const words = WORDS[language];
    const phone = await world().page();
    await phone.goto(`${world().site}/phone/demo-shop?lang=${language}`);
    await phone.evaluate((number) => void ((document.getElementById('number') as HTMLInputElement).value = number), language === 'en' ? '15550001001' : '15550001002');
    await phone.until('the telephone is a new one', () => phone.evaluate(() => document.querySelector('#talk .one') === null));
    await say(phone, language, words.hours);
    await say(phone, language, words.order);
    await assertSound(phone, language, `whatsapp-phone-${language}`);
    const link = await phone.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('#talk a')].at(-1)?.href);
    assert.ok(link, 'a link to sign in');
    await say(phone, language, words.hours);
    const page = await world().page();
    await page.goto(link);
    await assertSound(page, language, `whatsapp-sign-in-${language}`);
    await page.click({ role: 'button' });
    await page.click({ role: 'button', name: 'cust-1' });
    await page.until('the digits are there', () => page.evaluate(() => document.querySelector('.digits') !== null));
    await assertSound(page, language, `whatsapp-digits-${language}`);
    await say(phone, language, await page.text('.digits'));
    await say(phone, language, words.cancel);
    await phone.click({ role: 'button', name: 'Confirm' });
    await phone.until('it was done', () => phone.evaluate(() => (document.querySelector('#talk .one:last-child')?.textContent ?? '').length > 0 && document.querySelectorAll('#talk .mine').length === 6 && !document.querySelector('#talk .one:last-child')?.classList.contains('mine')));
    await assertSound(phone, language, `whatsapp-done-${language}`);
  });

  test(`${language}: two people turn the channel on, who decides reads what passes through the provider, a number is looked up, and one person turns it off`, { timeout: 180_000 }, async () => {
    const texts = TEXTS[language];
    const where = OFF[language];
    const maker = await world().staff(where, 'demo-admin', language);
    await goTo(maker, language, 's.whatsapp');
    assert.equal((await maker.text('main')).includes(texts['a.whatsappOff']), false, 'what is off cannot be turned off');
    await maker.click({ role: 'button', name: texts['a.setWhatsapp'], within: 'main' });
    for (const [label, value] of [['l.numberId', language === 'en' ? '100000000000002' : '100000000000004'], ['l.webhookWordRef', `env:${where}_WEBHOOK_WORD`], ['l.appSecretRef', `env:${where}_APP_SECRET`], ['l.accessTokenRef', `env:${where}_ACCESS_TOKEN`], ['l.reason', 'customers write there']] as const) await maker.fill({ role: 'textbox', name: texts[label], within: 'dialog[open]' }, value);
    await assertSound(maker, language, `whatsapp-form-${language}`);
    await send(maker, language, 'u.waits');
    await agreeAndApply(world(), language, { maker, where, checker: 'demo-privacy', look: async (page) => {
      await page.sees(world().modules.whatsapp.passes[language] as string, 'dialog[open]');
      await assertSound(page, language, `whatsapp-decide-${language}`);
    } });
    await goTo(maker, language, 's.whatsapp');
    await maker.sees(`env:${where}_APP_SECRET`, 'main');
    await assertSound(maker, language, `whatsapp-on-${language}`);
    await maker.click({ role: 'button', name: texts['a.lookup'], within: 'main' });
    await maker.fill({ role: 'textbox', name: texts['l.telephone'], within: 'dialog[open]' }, '+1 555 000 1001');
    await maker.click({ role: 'button', name: texts['u.send'], within: 'dialog[open]' });
    await maker.sees('line:whatsapp:', 'body');
    await assertSound(maker, language, `whatsapp-number-${language}`);
    await maker.click({ role: 'button', name: texts['u.close'] });
    await maker.click({ role: 'button', name: texts['a.whatsappOff'], within: 'main' });
    await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'over');
    await send(maker, language, 'u.done');
    await goTo(maker, language, 's.approvals');
    await goTo(maker, language, 's.whatsapp');
    assert.equal((await maker.text('main')).includes(texts['a.whatsappOff']), false);
  });
}
