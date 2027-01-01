/** The telephone as people see it: the page of the demo from which somebody calls, the digits in the chat, and the section of the console where two people turn it on and one turns it off. In either language. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textsFor } from '../../apps/widget/src/texts.js';
import type { Page } from './page.mjs';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, send } from './world.js';

const world = browserWorld(() => ({ calls: true }));
const OFF = { en: 'demo-hotel', ar: 'demo-clinic' } as const;
const WORDS = {
  en: { call: 'Call', agree: '1', words: 'What you say', say: 'Say it', keys: 'Keys', press: 'Press', hangUp: 'Hang up', signIn: 'Sign in as cust-demo', signedIn: /You are signed in for this call/, done: /cancelled/i, ended: 'The call has ended.' },
  ar: { call: 'اتصال', agree: '2', words: 'ما تقوله', say: 'قل ذلك', keys: 'المفاتيح', press: 'اضغط', hangUp: 'إنهاء المكالمة', signIn: 'الدخول باسم cust-demo', signedIn: /تم تسجيل دخولك لهذه المكالمة/, done: /أُلغي|ألغي|إلغاء|cancelled/i, ended: 'انتهت المكالمة.' },
} as const;

/** Does something and waits until the platform has answered. */
async function heard(phone: Page, act: () => Promise<unknown>): Promise<string> {
  const count = (): Promise<number> => phone.evaluate(() => document.querySelectorAll('#talk .one:not(.mine)').length);
  const before = await count();
  await act();
  await phone.until('the platform answered', async () => (await count()) > before && (await phone.evaluate(() => document.querySelector<HTMLButtonElement>('#hangUp')?.disabled === false)));
  return phone.text('#talk');
}

for (const language of LANGUAGES) {
  test(`${language}: somebody calls from the page, agrees with a key, signs in with the digits the chat shows them, and has an order cancelled`, { timeout: 180_000 }, async () => {
    const [words, texts] = [WORDS[language], textsFor(language)];
    const phone = await world().page();
    await phone.goto(`${world().site}/call/demo-shop?lang=${language}`);
    await assertSound(phone, language, `call-page-${language}`);
    const say = (text: string): Promise<string> => heard(phone, async () => {
      await phone.fill({ role: 'textbox', name: words.words }, text);
      await phone.click({ role: 'button', name: words.say });
    });
    await heard(phone, () => phone.click({ role: 'button', name: words.call }));
    await heard(phone, () => phone.click({ role: 'button', name: words.agree }));
    const { page, chat } = await world().customer('demo-shop', language);
    assert.equal(await chat.evaluate(() => document.querySelector('.telephone')?.getAttribute('data-shown')), 'false', 'only for somebody who has signed in');
    await page.click({ role: 'button', name: words.signIn });
    await chat.until('the button is there', () => chat.evaluate(() => document.querySelector('.telephone')?.getAttribute('data-shown') === 'true'));
    await chat.click({ role: 'button', name: texts.onTelephone });
    await assertSound(chat, language, `call-warning-${language}`);
    await chat.click({ role: 'button', name: texts.showDigits });
    await chat.sees(texts.digitsHere);
    await assertSound(chat, language, `call-digits-${language}`);
    const digits = (await chat.text('.digits')).replace(/\D/g, '');
    assert.equal(digits.length, 8);
    await heard(phone, () => phone.click({ role: 'button', name: '9' }));
    const signedIn = await heard(phone, async () => {
      await phone.fill({ role: 'textbox', name: words.keys }, digits);
      await phone.click({ role: 'button', name: words.press });
    });
    assert.match(signedIn, words.signedIn);
    assert.match(await say('cancel order DS-20417'), /2 0 4 1 7/);
    assert.match(await heard(phone, () => phone.click({ role: 'button', name: '1' })), words.done);
    await assertSound(phone, language, `call-done-${language}`);
    await phone.click({ role: 'button', name: words.hangUp });
    await phone.sees(words.ended);
  });

  test(`${language}: two people turn the telephone on, who decides reads what passes through the provider, and one person turns it off`, { timeout: 180_000 }, async () => {
    const texts = TEXTS[language];
    const where = OFF[language];
    const maker = await world().staff(where, 'demo-admin', language);
    await goTo(maker, language, 's.telephone');
    assert.equal((await maker.text('main')).includes(texts['a.callsOff']), false, 'what is off cannot be turned off');
    await maker.click({ role: 'button', name: texts['a.setCalls'], within: 'main' });
    for (const [label, value] of [['l.callNumber', '99955500102'], ['l.signatureSecretRef', `env:${where}_CALL_SIGNATURE`], ['l.reason', 'customers call']] as const) await maker.fill({ role: 'textbox', name: texts[label], within: 'dialog[open]' }, value);
    await maker.fill({ role: 'textbox', name: texts['l.minutesPerDay'], within: 'dialog[open]' }, '60');
    await assertSound(maker, language, `call-form-${language}`);
    await send(maker, language, 'u.waits');
    await agreeAndApply(world(), language, { maker, where, checker: 'demo-privacy', look: async (page) => {
      await page.sees(world().modules.calls.passes[language] as string, 'dialog[open]');
      await assertSound(page, language, `call-decide-${language}`);
    } });
    await goTo(maker, language, 's.telephone');
    await maker.sees(`env:${where}_CALL_SIGNATURE`, 'main');
    await assertSound(maker, language, `call-on-${language}`);
    await maker.click({ role: 'button', name: texts['a.callsOff'], within: 'main' });
    await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'over');
    await send(maker, language, 'u.done');
    await goTo(maker, language, 's.approvals');
    await goTo(maker, language, 's.telephone');
    assert.equal((await maker.text('main')).includes(texts['a.callsOff']), false);
  });
}
