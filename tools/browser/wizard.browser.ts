/** The wizard that connects a system of a tenant's own, step by step: with an OpenAPI document in English, with a tool server in Arabic, up to the customer who uses it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from './page.mjs';
import { TEXTS, agreeAndApply, asks, assertSound, browserWorld, goTo, settled, type Language } from './world.js';

const world = browserWorld();
interface Settled { readonly title: string; readonly phrases: string; readonly questions?: Readonly<Record<string, string>>; readonly leftOut?: readonly string[]; readonly reads?: true }
interface Journey { readonly name: string; readonly kind: 'rest' | 'mcp'; readonly operations: Readonly<Record<string, Settled>>; readonly say: readonly string[]; readonly looked: RegExp; readonly done: RegExp }

const JOURNEYS: Readonly<Record<Language, Journey>> = {
  en: {
    name: 'Deliveries', kind: 'rest', say: ['show my deliveries', 'move my delivery', 'DL-1001', '2030-01-20'], looked: /DL-1001/, done: /moved/,
    operations: { listDeliveries: { title: 'Your deliveries', phrases: 'my deliveries\nشحناتي', leftOut: ['/deliveries/*/routeNotes'] }, moveDelivery: { title: 'Move a delivery', phrases: 'move delivery\nmove my delivery', questions: { deliveryId: 'Which delivery?', newDate: 'On which day should it come?' } } },
  },
  ar: {
    name: 'Points', kind: 'mcp', say: ['كم نقاطي', 'التبرع بالنقاط', '50'], looked: /900/, done: /donated/,
    operations: { get_points: { title: 'نقاطك', phrases: 'my points\nنقاطي\nكم نقاطي', reads: true }, donate_points: { title: 'التبرع بالنقاط', phrases: 'donate points\nالتبرع بالنقاط', questions: { points: 'كم نقطة؟' } } },
  },
};
/** As the console writes a name of the system into a line of either direction. */
const asCode = (name: string): string => `\u2066${name}\u2069`;
const CARD = 'details.operation';

/** What a person says about one operation: whether it is used, how customers call it, and what they are asked and shown. */
async function settle(page: Page, language: Language, name: string, { title, phrases, questions = {}, leftOut = [], reads }: Settled): Promise<void> {
  const texts = TEXTS[language];
  const own = { within: CARD, containing: name };
  const locale = new Intl.DisplayNames([language], { type: 'language' }).of(language);
  if (!(await page.evaluate((card, text) => [...document.querySelectorAll<HTMLDetailsElement>(card)].find((one) => one.querySelector('summary')?.textContent?.includes(text))?.open, CARD, name))) await page.click({ role: 'summary', name, exact: false, ...own });
  await page.click({ role: 'checkbox', name: `${texts['c.use']}: ${name}`, ...own });
  if (reads) await page.choose({ name: texts['c.does'], ...own }, 'read');
  await page.fill({ role: 'textbox', name: `${texts['c.actionTitle']} (${locale})`, ...own }, title);
  await page.fill({ role: 'textbox', name: texts['c.phrases'], ...own }, phrases);
  for (const [field, question] of Object.entries(questions)) {
    await page.choose({ name: `${texts['c.whereFrom']}: ${asCode(field)}`, ...own }, 'ask');
    for (const one of ['en', 'ar']) await page.fill({ role: 'textbox', name: `${texts['c.question']}: ${asCode(field)} (${new Intl.DisplayNames([language], { type: 'language' }).of(one)})`, ...own }, question);
  }
  for (const pointer of leftOut) await page.choose({ name: `${texts['c.showIt']}: ${asCode(pointer)}`, ...own }, 'leave_out');
  await page.click({ role: 'checkbox', name: texts['c.reviewed'], ...own });
}

async function onward(page: Page, language: Language, step: 'c.connection' | 'c.operations' | 'c.trial' | 'c.approval'): Promise<void> {
  await page.click({ role: 'button', within: '.wizard > .buttons button.main, .wizard > .buttons', name: new RegExp(`^(?:${TEXTS[language]['c.saveOn']}|${TEXTS[language]['c.next']})$`) });
  await page.sees(TEXTS[language][step], '.wizard > h3');
  assert.equal((await page.focused()).name, TEXTS[language][step], 'whoever goes on is at the heading of the next step');
}

/** The customer sees what was connected, and does what it can. */
async function used(language: Language, { say, looked, done }: Journey): Promise<void> {
  const { page: shop, chat } = await world().customer('demo-shop', language);
  await shop.click({ role: 'button', name: /cust-demo/ });
  await chat.sees('Mira', 'header');
  for (const [index, text] of say.entries()) {
    await chat.until('one can write', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));
    await chat.fill({ role: 'textbox', within: '.write' }, text);
    await chat.press('Enter');
    await chat.until(`an answer to ${text}`, () => chat.evaluate((count) => document.querySelectorAll('article.theirs').length === count, index + 1));
    if (index === 0) await chat.sees(looked);
  }
  await assertSound(chat, language, `wizard-${language}-customer`);
  await chat.click({ role: 'button', within: 'article.theirs:last-of-type .buttons' });
  await chat.sees(done);
  await assertSound(chat, language, `wizard-${language}-customer-done`);
}

for (const language of ['en', 'ar'] as const) {
  const { name, kind, operations, say } = JOURNEYS[language];
  test(`${language}: ${name} is connected, tried, agreed to, and used by a customer`, { timeout: 180_000 }, async () => {
    const texts = TEXTS[language];
    // Customers were served before: so the rules that come with it are approved over their effect, whoever ran before this.
    await asks(world(), 'where is my order DS-20417?');
    const page = await world().staff('demo-shop', 'demo-admin', language);
    await goTo(page, language, 's.connect');
    await page.fill({ role: 'textbox', name: texts['c.draftTitle'] }, name);
    await page.click({ role: 'button', name: texts['c.begin'] });
    await page.fill({ role: 'textbox', name: texts['c.brandName'] }, 'Mira');
    await page.fill({ role: 'textbox', name: texts['c.brandColor'] }, '#0b5c8a');
    await assertSound(page, language, `wizard-${language}-1`);
    await onward(page, language, 'c.connection');

    await page.choose({ name: texts['c.kind'] }, kind);
    await page.fill({ role: 'textbox', name: texts['c.systemName'] }, name);
    await page.fill({ role: 'textbox', name: texts['c.location'] }, `${world().site}/systems/${name.toLowerCase()}`);
    if (kind === 'rest') await page.fill({ role: 'textbox', name: texts['c.url'] }, `${world().site}/systems/deliveries/openapi.json`);
    await page.click({ role: 'button', name: texts[kind === 'rest' ? 'c.read' : 'c.readTools'] });
    await page.sees(texts['c.found']);
    await assertSound(page, language, `wizard-${language}-2`);
    await onward(page, language, 'c.operations');

    for (const [operation, settled] of Object.entries(operations)) await settle(page, language, operation, settled);
    await page.click({ role: 'button', name: texts['c.save'], within: '.wizard > .buttons' });
    await page.until('it is kept', () => page.evaluate((save) => ![...document.querySelectorAll('.wizard > .buttons button')].some((one) => one.textContent === save), texts['c.save']));
    await assertSound(page, language, `wizard-${language}-3`);
    await page.resize(400, 900);
    await assertSound(page, language, `wizard-${language}-3-narrow`);
    await page.resize(1280, 900);
    await onward(page, language, 'c.trial');

    for (const [index, text] of say.entries()) {
      await page.fill({ role: 'textbox', name: texts['c.write'] }, text);
      await page.press('Enter');
      await page.until(`an answer to ${text}`, () => page.evaluate((count) => document.querySelectorAll('.talk .theirs').length === count, index + 1));
    }
    await page.click({ role: 'button', name: texts['c.yes'] });
    await page.sees(texts['c.wouldSend'], '.talk');
    await assertSound(page, language, `wizard-${language}-4`);
    await onward(page, language, 'c.approval');
    await page.fill({ role: 'textbox', name: texts['l.reason'] }, `connect ${name}`);
    await assertSound(page, language, `wizard-${language}-5`);
    await page.click({ role: 'button', name: texts['c.submit'] });
    await page.sees(texts['c.sent']);
    await agreeAndApply(world(), language, { maker: page, where: 'demo-shop', checker: 'demo-admin-2', look: async (second) => {
      await second.sees(name, 'dialog[open]');
      await second.sees(texts['q.missing'], 'dialog[open]');
      await assertSound(second, language, `wizard-${language}-decide`);
      await second.click({ role: 'button', name: texts['q.make'], within: 'dialog[open]' });
      await second.sees(texts['q.pastOnly'], 'dialog[open]');
      await assertSound(second, language, `wizard-${language}-effect`);
    } });
    await settled(page, language);
    await used(language, JOURNEYS[language]);
  });
}
