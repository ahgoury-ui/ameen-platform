/** The WhatsApp channel as people see it: the telephone of the demo with the sign-in of a customer, and the section of the console where two people turn it on and one turns it off. In either language. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from './page.mjs';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, send, type Language } from './world.js';

const world = browserWorld(() => ({ whatsapp: true }));
const OFF = { en: 'demo-hotel', ar: 'demo-clinic' } as const;
// Without a model the requests about orders are understood in English only; an answer is in the language of the last message, and so are the pages of the sign-in.
const WORDS = {
  en: { write: 'Your message', send: 'Send', hours: 'What are your opening hours?', order: 'Where is my order DS-20417?', cancel: 'Cancel order DS-20417', open: /open 09:00/, signedIn: /You are signed in here/ },
  ar: { write: 'رسالتك', send: 'إرسال', hours: 'ما هي ساعات العمل؟', order: 'where is my order DS-20417', cancel: 'cancel order DS-20417', open: /هذا ما ورد في المستند/, signedIn: /تم تسجيل دخولك هنا/ },
} as const;

interface Awaited {
  /** In the words of what came, all of it together. */
  readonly text?: RegExp;
  /** A link to go to. */
  readonly link?: true;
  readonly button?: string;
}
/** What came after the last thing the customer did. */
const cameOf = (phone: Page): Promise<{ readonly text: string; readonly link?: string; readonly buttons: readonly string[] }> => phone.evaluate(() => {
  const all = [...document.querySelectorAll<HTMLElement>('#talk .one')];
  const since = all.slice(all.findLastIndex((one) => one.classList.contains('mine')) + 1);
  const links = since.flatMap((one) => [...one.querySelectorAll('a')].map(({ href }) => href));
  return { text: since.map((one) => one.textContent ?? '').join('\n'), ...(links.length > 0 ? { link: links.at(-1) as string } : {}), buttons: since.flatMap((one) => [...one.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '')) };
});
/** Waits for the very thing the next step needs: an answer can be several messages, and the first of them is not the last. */
async function until(phone: Page, what: string, { text, link, button }: Awaited): Promise<string | undefined> {
  await phone.until(what, async () => {
    const came = await cameOf(phone);
    return (text === undefined || text.test(came.text)) && (link === undefined || came.link !== undefined) && (button === undefined || came.buttons.includes(button));
  });
  return (await cameOf(phone)).link;
}
/** Writes on the telephone and waits until what is meant came back. */
async function say(phone: Page, language: Language, text: string, what: string, wanted: Awaited): Promise<string | undefined> {
  const mine = (): Promise<number> => phone.evaluate(() => document.querySelectorAll('#talk .mine').length);
  const before = await mine();
  await phone.fill({ role: 'textbox', name: WORDS[language].write }, text);
  await phone.click({ role: 'button', name: WORDS[language].send });
  await phone.until('it is written', async () => (await mine()) > before);
  return until(phone, what, wanted);
}

for (const language of LANGUAGES) {
  test(`${language}: a customer writes on the telephone, opens the link, signs in, types the digits and confirms with a button`, { timeout: 180_000 }, async () => {
    const words = WORDS[language];
    const phone = await world().page();
    await phone.goto(`${world().site}/phone/demo-shop?lang=${language}`);
    await phone.evaluate((number) => void ((document.getElementById('number') as HTMLInputElement).value = number), language === 'en' ? '15550001001' : '15550001002');
    await phone.until('the telephone is a new one', () => phone.evaluate(() => document.querySelector('#talk .one') === null));
    await say(phone, language, words.hours, 'the first answer, with the notice before it', { text: words.open });
    const link = await say(phone, language, words.order, 'a link to sign in', { link: true });
    await assertSound(phone, language, `whatsapp-phone-${language}`);
    await say(phone, language, words.hours, 'the opening hours', { text: words.open });
    const page = await world().page();
    await page.goto(link as string);
    await assertSound(page, language, `whatsapp-sign-in-${language}`);
    await page.click({ role: 'button' });
    await page.click({ role: 'button', name: 'cust-1' });
    await page.until('the digits are there', () => page.evaluate(() => document.querySelector('.digits') !== null));
    await assertSound(page, language, `whatsapp-digits-${language}`);
    await say(phone, language, await page.text('.digits'), 'the sign-in is told', { text: words.signedIn });
    await say(phone, language, words.cancel, 'the question with its button', { button: 'Confirm' });
    await phone.click({ role: 'button', name: 'Confirm' });
    await until(phone, 'it was done', { text: /Status: cancelled/ });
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
