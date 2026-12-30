/** The way into the consoles and out of them, and the page from which it starts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, PLATFORM, TEXTS, assertSound, browserWorld, consoleOf } from './world.js';

const world = browserWorld();

for (const language of LANGUAGES) {
  test(`${language}: one signs in with the keyboard, the language stays, and after signing out nothing is shown`, { timeout: 60_000 }, async () => {
    const [texts, page] = [TEXTS[language], await world().page()];
    await page.goto(consoleOf(world(), 'demo-shop'));
    await page.choose({ within: '.language' }, language);
    await page.sees(texts['u.signInIntro']);
    await assertSound(page, language, `sign-in-${language}`);
    await page.resize(320, 600);
    await assertSound(page, language, `sign-in-${language}-narrow`);
    await page.resize(1280, 900);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.press('Tab');
    assert.match((await page.focused()).name, new RegExp(`^${texts['u.signInWith']} `));
    await page.press('Enter');
    await page.click({ role: 'button', name: 'demo-business' });
    await page.sees(texts['i.overview'], 'main');
    assert.match(await page.text('header'), /demo-business/);
    assert.equal(await page.evaluate(() => document.documentElement.lang), language);

    await page.click({ role: 'button', name: texts['u.signOut'] });
    await page.sees(texts['u.signInIntro']);
    await page.goto(`${consoleOf(world(), 'demo-shop')}#/knowledge`);
    await page.sees(texts['u.signInIntro']);
    assert.deepEqual(page.problems, []);
  });

  test(`${language}: a sign-in that failed says so, and so does one that has ended`, { timeout: 60_000 }, async () => {
    const texts = TEXTS[language];
    const page = await world().staff(PLATFORM, 'demo-owner', language);
    // The cookie is gone, as after its time.
    await page.wire.send('Network.clearBrowserCookies', {}, page.session);
    await page.click({ role: 'link', name: texts['s.tenants'], within: '.shell > nav' });
    await page.sees(texts['u.ended'], '[role="alert"]');
    // That the server no longer knows who asks is what the browser is to report here, and nothing else.
    assert.deepEqual(page.problems.splice(0).filter((problem) => !/status of 401/.test(problem)), []);
    await assertSound(page, language, `ended-${language}`);
    await page.goto(`${consoleOf(world(), PLATFORM)}?sign-in=failed`);
    await page.sees(texts['u.signInFailed'], '[role="alert"]');
    await assertSound(page, language, `failed-${language}`);
    await page.goto(`${consoleOf(world(), PLATFORM)}?sign-in=stale`);
    await page.sees(texts['u.signInStale'], '[role="alert"]');
    await assertSound(page, language, `stale-${language}`);
  });
}
