/** A customer who asks for a person, on the page of a business, in both languages: who takes the request is another program than the page. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { demoStaff } from '../lib/demo.mjs';
import { QUEUES } from '../tests/admin-helpers.js';
import type { Place } from './page.mjs';
import { LANGUAGES, assertSound, browserWorld, type Language } from './world.js';

const world = browserWorld();
const TENANTS = { en: 'demo-shop', ar: 'demo-bank' } as const;
const WORDS = {
  en: { message: 'Your message', ask: 'I want to speak to a person', waits: 'Waiting for a person: Customer service', taken: 'A person answers you: Customer service', person: 'Customer service · a person', answer: 'Good morning. I look into it.' },
  ar: { message: 'رسالتك', ask: 'أريد التحدث مع موظف', waits: 'بانتظار موظف: خدمة العملاء', taken: 'يرد عليك موظف: خدمة العملاء', person: 'خدمة العملاء · موظف', answer: 'صباح الخير. سأنظر في الأمر.' },
} as const;
const by = (tenant: string) => ({ principal: demoStaff('demo-desk', tenant, ['desk']) });
const status = (chat: Place): Promise<string> => chat.text('.people [role=status]');

/** Two people have named the queues of this tenant, which is not what these tests are about. */
async function answersCustomers(tenant: string): Promise<void> {
  const { handoff } = world().modules.runtime;
  if ((await handoff.get(tenantScope(tenant))).version === 0) await handoff.set(tenantScope(tenant), QUEUES as never, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'chg_demo', replaces: 0 });
}

async function write(chat: Place, language: Language, text: string): Promise<void> {
  await chat.fill({ role: 'textbox', name: WORDS[language].message }, text);
  await chat.press('Enter');
}

for (const language of LANGUAGES) {
  const words = WORDS[language];
  const tenant = TENANTS[language];
  test(`${language}: a customer asks for a person, is answered by one without writing again, and goes on with the assistant`, { timeout: 120_000 }, async () => {
    await answersCustomers(tenant);
    const { desk } = world().modules.runtime;
    const { page, chat } = await world().customer(tenant, language);
    assert.equal(await chat.evaluate(() => getComputedStyle(document.querySelector('.people')!).display), 'none');
    await write(chat, language, words.ask);
    await chat.until('it says that the request waits', async () => (await status(chat)) === words.waits);
    await assertSound(chat, language, `people-${language}-waits`);

    const { items: [found] } = await desk.list(tenantScope(tenant), { ...by(tenant), state: 'waiting' });
    assert.ok(found);
    await desk.take(tenantScope(tenant), found.id, by(tenant));
    assert.deepEqual(await desk.send(tenantScope(tenant), found.id, { ...by(tenant), text: words.answer, key: 'one-answer-1' }), { sent: true });
    // The page asks by itself when the time has come that it was told.
    await chat.until('the answer of the person is there', () => chat.evaluate((text) => document.querySelector('.log')?.textContent?.includes(text) === true, words.answer), 40_000);
    assert.equal(await status(chat), words.taken);
    assert.equal(await chat.text('article.person h3'), words.person);
    await assertSound(chat, language, `people-${language}-taken`);

    const before = await chat.evaluate(() => document.querySelectorAll('article').length);
    await write(chat, language, 'DS-20417');
    await chat.until('the message is with the person', async () => JSON.stringify(await desk.get(tenantScope(tenant), found.id, by(tenant))).includes('DS-20417') && chat.evaluate(() => document.querySelector('.working')?.textContent === ''));
    assert.equal(await chat.evaluate(() => document.querySelectorAll('article').length), before + 1, 'the message, and nothing of the assistant');

    await chat.click({ role: 'button', within: '.people' });
    await chat.until('the request is over', () => chat.evaluate(() => getComputedStyle(document.querySelector('.people')!).display === 'none'));
    assert.equal((await chat.focused()).name, words.message, 'one goes on writing');
    await assertSound(chat, language, `people-${language}-left`);
    assert.equal((await desk.get(tenantScope(tenant), found.id, by(tenant))).state, 'closed');
    assert.deepEqual(page.problems, []);
  });
}

test('en: on a phone the way out and the field both have room', { timeout: 60_000 }, async () => {
  await answersCustomers('demo-shop');
  const { chat } = await world().customer('demo-shop', 'en', { width: 320, height: 568 });
  await write(chat, 'en', WORDS.en.ask);
  await chat.until('it says that the request waits', async () => (await status(chat)) === WORDS.en.waits);
  await assertSound(chat, 'en', 'people-en-phone');
});
