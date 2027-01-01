/** From a public page to the first answer of a trial, as somebody does it who has never been here: with the keyboard, in either language, and with nobody of the operator's doing anything. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wordsIn } from '../../packages/server/src/http/trial-texts.js';
import type { Page } from './page.mjs';
import { LANGUAGES, PLATFORM, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, send, settled, type Language } from './world.js';

const world = browserWorld(() => ({ signUp: true }));
const ADDRESS: Readonly<Record<Language, string>> = { en: 'visitor.one@visitors.example', ar: 'visitor.two@visitors.example' };
const signUp = (language: Language): string => `http://try.localhost:${world().port}/sign-up?lang=${language}`;

/** Goes on with the keyboard until the wanted thing has it, which has to be seen there. */
async function tabTo(page: Page, role: string, name: string): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    await page.press('Tab');
    const at = await page.focused();
    if (at.role !== role || !at.name.includes(name)) continue;
    assert.ok(at.seen, `${name} cannot be seen where the keyboard is`);
    return;
  }
  assert.fail(`the keyboard does not reach ${name}`);
}
/** The link of the newest letter to an address, read on the page that shows them. */
async function linkFor(address: string): Promise<string> {
  const letters = await world().page();
  const link = await letters.until('the letter', async () => {
    await letters.goto(`${world().site}/letters`);
    return letters.evaluate((to) => [...document.querySelectorAll('pre')].find((one) => one.textContent.includes(`To: ${to}`))?.querySelector('a')?.href, address);
  });
  return link;
}

/** A chat of the same host is told of by the browser with a warning: its sandbox keeps nothing from a page that is ours as well. */
async function soundWithChat(page: Page, language: Language, name: string): Promise<void> {
  page.problems.splice(0, page.problems.length, ...page.problems.filter((one) => !one.includes('can escape its sandboxing')));
  await assertSound(page, language, name);
}

for (const language of LANGUAGES) {
  test(`${language}: an address, a letter, a press, and the assistant answers the question that was suggested; the console shows it to the same person`, { timeout: 180_000 }, async () => {
    const [words, texts] = [wordsIn(language), TEXTS[language]];
    const page = await world().page();
    await page.goto(signUp(language));
    await assertSound(page, language, `trial-sign-up-${language}`);
    await tabTo(page, 'textbox', words.address);
    await page.type(ADDRESS[language]);
    await tabTo(page, 'button', words.send);
    await page.press('Enter');
    await page.sees(words.sent, 'main');
    await assertSound(page, language, `trial-sent-${language}`);

    await page.goto(await linkFor(ADDRESS[language]));
    await page.sees(ADDRESS[language], 'main');
    await page.sees(words.makeOwn, 'main');
    await assertSound(page, language, `trial-open-${language}`);
    await tabTo(page, 'button', words.go);
    await page.press('Enter');
    await page.sees(words.about, 'main');
    await page.until('the page of the trial is at an address without the word of the sign-in', () => page.evaluate(() => location.pathname === '/trial' && location.search === ''));

    const question = await page.evaluate(() => document.querySelector('.ask')?.textContent ?? '');
    assert.ok(question.length > 5);
    // The chat is of the same host as this page, so the browser has no place of its own for it, and the page can be asked.
    await page.until('the question is in the field, which has the keyboard', () => page.evaluate((text) => {
      const chat = document.querySelector('iframe')?.contentDocument;
      const field = chat?.querySelector('textarea');
      return field?.value === text && chat?.activeElement === field && chat?.querySelector<HTMLButtonElement>('.write button')?.disabled === false;
    }, question));
    await soundWithChat(page, language, `trial-${language}`);
    await page.press('Enter');
    await page.until('the first answer', () => page.evaluate(() => {
      const chat = document.querySelector('iframe')?.contentDocument;
      return (chat?.querySelector('article.theirs')?.textContent ?? '').trim().length > 10 && chat?.querySelector('.working')?.textContent === '';
    }));
    await soundWithChat(page, language, `trial-answer-${language}`);

    await page.click({ role: 'link', name: words.console });
    await page.sees(texts['s.conversations'], '.shell > nav');
    await page.until('a section of the console', () => page.evaluate(() => document.querySelector('main h1') !== null));
    await soundWithChat(page, language, `trial-console-${language}`);
  });

  test(`${language}: what was written wrongly is said beside it, a link that is over leads to a new one, and one who has a trial ends it`, { timeout: 180_000 }, async () => {
    const words = wordsIn(language);
    const page = await world().page();
    await page.goto(`http://try.localhost:${world().port}/sign-up/open?code=not-a-code&lang=${language}`);
    await page.sees(words.over, 'main');
    page.problems.length = 0;
    await page.click({ role: 'link', name: words.anew });
    await page.fill({ role: 'textbox' }, 'visitor@nowhere');
    await page.click({ role: 'button', name: words.send });
    await page.sees(words.wrong, 'main');
    page.problems.length = 0;
    await assertSound(page, language, `trial-wrong-${language}`);
    const address = `ends.${language}@visitors.example`;
    await page.fill({ role: 'textbox' }, address);
    await page.click({ role: 'button', name: words.send });
    await page.sees(words.sent, 'main');
    await page.goto(await linkFor(address));
    await page.click({ role: 'button', name: words.go });
    await page.sees(words.endHow, 'main');
    await page.click({ role: 'checkbox' });
    await page.click({ role: 'button', name: words.endButton });
    await page.sees(words.ended, 'main');
    await soundWithChat(page, language, `trial-ended-${language}`);
  });
}

for (const language of LANGUAGES) {
  test(`${language}: the operator reads which trials there are without anybody's address, and one person closes sign-up at once`, { timeout: 180_000 }, async () => {
    const [texts, words] = [TEXTS[language], wordsIn(language)];
    const page = await world().staff(PLATFORM, 'demo-owner', language);
    await goTo(page, language, 's.trials');
    await page.sees('trial-', 'main table');
    assert.doesNotMatch(await page.text('main'), /visitors\.example/);
    await assertSound(page, language, `trials-${language}`);
    await page.click({ role: 'button', name: texts['a.closeSignUp'], within: 'main' });
    await page.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'enough for today');
    await send(page, language);
    const visitor = await world().page();
    await visitor.goto(signUp(language));
    await visitor.sees(words.closed, 'main');
    await assertSound(visitor, language, `trial-closed-${language}`);
    // Two people open it again, as the form asks for it: the next test needs it, and so does whoever closed it too early.
    await settled(page, language, 's.trials');
    await page.click({ role: 'button', name: texts['a.openSignUp'], within: 'main' });
    await page.fill({ role: 'textbox', name: texts['l.plan'], within: 'dialog[open]' }, 'demo-trial');
    await page.fill({ role: 'textbox', name: texts['l.version'], within: 'dialog[open]' }, '1');
    await page.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'a new day');
    await send(page, language, 'u.waits');
    await agreeAndApply(world(), language, { maker: page, where: PLATFORM, checker: 'demo-owner-2', look: async (second) => void (await second.sees('demo-trial', 'dialog[open]')) });
    await visitor.goto(signUp(language));
    await visitor.sees(words.signUp, 'main');
  });
}
