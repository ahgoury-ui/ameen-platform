/** What the other files rely on: that a page which is wrong is found to be wrong. Each fault is planted in a page that has none. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserWorld } from './world.js';

const world = browserWorld();
const PLANTED: readonly (readonly [html: string, found: RegExp, rightToLeft?: true])[] = [
  ['<div style="overflow: hidden; width: 5rem; white-space: nowrap">a text that has no room here</div>', /cut off/],
  ['<p style="position: absolute; left: -4rem; width: 9rem">begins outside</p>', /cut off/],
  ['<div style="width: 200vw">wide</div>', /wider than its window/],
  ['<p style="margin: 0">one line</p><p style="margin: -1.5rem 0 0">another line</p>', /overlaps/],
  ['<p style="width: 3rem; overflow-wrap: anywhere">extraordinary</p>', /torn apart/],
  ['<p style="width: 6rem"><time>Dec 28, 2026, 5:30 PM</time></p>', /torn apart/],
  ['<button style="width: 3rem; padding: .5rem 1rem; white-space: nowrap">Sending it</button>', /squeezed/],
  ['<button style="width: 3rem; height: 3rem"></button>', /has no name/],
  ['<button style="width: 9px; height: 9px; padding: 0" aria-label="x"></button>', /too small/],
  ['<p id="one">1</p><p id="one">2</p>', /two things have the id one/],
  ['<p>Total: undefined</p>', /what only a program says/],
  ['<p dir="ltr">هذا نص من اليسار</p>', /Arabic from left to right/, true],
  ['<p>أولًا, ثانيًا</p>', /comma of another script/, true],
];

test('each fault that is planted in a sound page is found, and the page without it has none', { timeout: 60_000 }, async () => {
  for (const [html, found, rightToLeft = false] of PLANTED) {
    const page = await world().page();
    await page.goto(`${world().site}/?x`);
    await page.evaluate((right) => {
      document.documentElement.lang = right ? 'ar' : 'en';
      document.documentElement.dir = right ? 'rtl' : 'ltr';
      document.body.innerHTML = right ? '<h1>عنوان</h1>' : '<h1>Title</h1>';
    }, rightToLeft);
    assert.deepEqual(await page.faults({ rightToLeft }), [], `before ${html}`);
    await page.evaluate((more) => document.body.insertAdjacentHTML('beforeend', more), html);
    const faults = await page.faults({ rightToLeft });
    assert.ok(faults.some((fault) => found.test(fault)), `${html}: ${faults.join()}`);
  }
  const page = await world().page();
  await page.goto(`${world().site}/`);
  assert.ok((await page.faults({ rightToLeft: true })).some((fault) => /not right to left/.test(fault)));
  await page.evaluate(() => {
    console.error('said by the page');
    setTimeout(() => { throw new Error('thrown by the page'); });
  });
  await page.until('both are kept', async () => page.problems.length === 2);
  assert.match(page.problems.join(), /said by the page.*thrown by the page/s);
});

test('what cannot be used is not taken for used: something in front of a frame, a field that takes nothing', { timeout: 60_000 }, async () => {
  const { page, chat } = await world().customer('demo-shop');
  const field = { role: 'textbox', name: 'Your message' };
  await chat.fill(field, 'one');
  await chat.fill(field, 'another');
  await chat.evaluate(() => document.querySelector('textarea')?.setAttribute('readonly', ''));
  await assert.rejects(chat.fill(field, 'more'), /did not take "more"[^]*the keyboard is here, at <textarea[^]*in the fields: "another"[^]*in the page around it: .*at <iframe/);
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div style="position: fixed; inset: 0; z-index: 2147483647"></div>'));
  await assert.rejects(chat.fill(field, 'more'), /the mouse does not reach/);
});
