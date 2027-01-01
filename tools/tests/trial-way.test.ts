/** The acceptance test of a trial: from the public page to the first answer, over HTTP, in both languages and with every pack, and what the pages do and do not do. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { send } from '../lib/http-client.mjs';
import { ADDRESS, HOUR, MINUTE, SIGN_UP_HOST, TRIALS, chatWord, comesIn, trialWorld, visitorOf, type Inside, type TrialWorld } from './trial-kit.js';

const says = (world: TrialWorld, { host }: Inside, token: string, path: string, body: object) => send(world.server.address, host, path, { token, body });

test('from the page to the first answer: every pack, in English and Arabic, with nobody of the operator\'s in between', async (t) => {
  const world = await trialWorld(t);
  for (const pack of ['generic', 'bank', 'hospitality']) {
    for (const lang of ['en', 'ar']) {
      const inside = await comesIn(world, { address: `${pack}.${lang}@visitors.example`, pack, lang });
      const page = await inside.visitor.go(inside.host, '/trial');
      assert.equal(page.status, 200);
      assert.match(page.text, lang === 'ar' ? /<html lang="ar" dir="rtl">/ : /<html lang="en">/);
      const question = /data-question="([^"]+)"/.exec(page.text)?.[1] ?? '';
      const known = world.server.modules.packs.find(({ id }) => id === pack)?.content.manifest.firstQuestions?.[0]?.[lang];
      assert.equal(question, known);
      const token = await chatWord(inside);
      const opened = await says(world, inside, token, '/v1/disclosure', { locale: lang });
      assert.deepEqual([opened.status, opened.json.signedIn, opened.json.locale], [200, true, lang], opened.text);
      const answer = await says(world, inside, token, '/v1/chat', { sessionId: opened.json.sessionId, idempotencyKey: `first-${pack}-${lang}`, input: { kind: 'text', text: question } });
      assert.equal(answer.status, 200, answer.text);
      assert.deepEqual([answer.json.status, answer.json.locale, answer.json.citations.length > 0, answer.json.ui.length > 0], ['answered', lang, true, true], answer.text);
      // And the console, as the one person, shows it.
      const me = await inside.visitor.api(inside.host, '/admin/api/me');
      assert.equal(me.status, 200, me.text);
      const found = await inside.visitor.api(inside.host, '/admin/api/conversations/search', { body: {} });
      assert.equal(found.json.items.length, 1, found.text);
      assert.equal((await inside.visitor.api(inside.host, '/admin/api/audit/verify', { body: {} })).json.verification.ok, true);
    }
  }
  assert.deepEqual(world.log.filter(({ level }) => level === 'error'), []);
});

test('the pages: opening a link does nothing, each says what it is for, and a form of another site is refused', async (t) => {
  const world = await trialWorld(t);
  const visitor = visitorOf(world);
  const page = await visitor.go(SIGN_UP_HOST, '/sign-up');
  assert.deepEqual([page.status, page.headers['set-cookie']], [200, undefined]);
  assert.match(page.text, /<input id="address" name="address" type="email"/);
  assert.match((await visitor.go(SIGN_UP_HOST, '/sign-up?lang=ar')).text, /dir="rtl".*جرّب المساعد/s);
  assert.match(String(page.headers['content-security-policy']), /^default-src 'none'; style-src 'sha256-[^']+'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'$/);

  for (const [form, says] of [[{ address: '"><script>alert(1)</script>@x.example', pack: 'bank' }, /not an address/], [{ address: ADDRESS, pack: 'none' }, /choose one/]] as const) {
    const wrong = await visitor.press(SIGN_UP_HOST, '/sign-up', { ...form, lang: 'en' });
    assert.equal(wrong.status, 400);
    assert.match(wrong.text, says);
    assert.equal(wrong.text.includes('<script'), false);
  }
  const form = { address: ADDRESS, pack: 'bank', lang: 'en' };
  for (const headers of [{ origin: 'https://www.demo-shop.example' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'null', 'sec-fetch-site': 'none' }] as Record<string, string>[]) assert.equal((await visitor.press(SIGN_UP_HOST, '/sign-up', form, headers)).status, 403, JSON.stringify(headers));
  assert.deepEqual(await world.letters(), []);

  assert.match((await visitor.press(SIGN_UP_HOST, '/sign-up', form)).text, /Look into your mailbox/);
  const code = await world.code();
  for (const who of [visitor, visitorOf(world), visitorOf(world)]) assert.equal((await who.go(SIGN_UP_HOST, `/sign-up/open?code=${code}`)).status, 200);
  assert.deepEqual((await world.left()).tenants, [], 'programs that look into mails open links too');
  const stranger = visitorOf(world);
  const theirs = await stranger.go(SIGN_UP_HOST, `/sign-up/open?code=${code}`);
  assert.deepEqual([theirs.text.includes(ADDRESS), theirs.text.includes('v…@visitors.example'), /another browser/.test(theirs.text)], [false, true, true]);
  assert.equal((await visitor.go(SIGN_UP_HOST, `/sign-up/open?code=${code}`)).text.includes(ADDRESS), true);
  assert.equal((await visitor.press(SIGN_UP_HOST, '/sign-up/open', { code, lang: 'en' }, { origin: 'https://www.demo-shop.example' })).status, 403);

  // The page speaks the language of the letter it was opened from, unless somebody chose another there.
  const english = { headers: { 'accept-language': 'en' } };
  await visitor.press(SIGN_UP_HOST, '/sign-up', { address: 'second@visitors.example', pack: 'bank', lang: 'ar' });
  const arabic = `/sign-up/open?code=${await world.code()}`;
  assert.match((await visitor.api(SIGN_UP_HOST, arabic, english)).text, /dir="rtl"/);
  assert.match((await visitor.api(SIGN_UP_HOST, `${arabic}&lang=en`, english)).text, /lang="en"/);

  const opened = await visitor.press(SIGN_UP_HOST, '/sign-up/open', { code, lang: 'en' });
  assert.equal(opened.status, 303);
  assert.match(String(opened.headers.location), new RegExp(`^http://trial-[a-z2-7]{16}\\.${TRIALS.replace('.', '\\.')}/trial/enter\\?word=[\\w-]{43}&lang=en$`));
  for (const one of [code, 'x', 'x'.repeat(500)]) assert.equal((await stranger.press(SIGN_UP_HOST, '/sign-up/open', { code: one, lang: 'en' })).status, 404);
  for (const path of ['/sign-up/open', '/sign-up/other', '/trial', '/trial/other']) assert.equal((await visitor.go(SIGN_UP_HOST, path)).status, 404, path);
  // No other host has the pages.
  for (const host of ['demo-shop.localhost', 'console.localhost', new URL(String(opened.headers.location)).host]) assert.equal((await visitor.go(host, '/sign-up')).status, 404, host);
});

test('a word leads in once and within a minute; whoever comes without one is told how to get in', async (t) => {
  const world = await trialWorld(t);
  const inside = await comesIn(world);
  const wordAgain = async (): Promise<string> => {
    const code = await world.code();
    return String((await inside.visitor.press(SIGN_UP_HOST, '/sign-up/open', { code, lang: 'en' })).headers.location);
  };
  const to = new URL(await wordAgain());
  const [one, two] = [visitorOf(world), visitorOf(world)];
  const came = await Promise.all([one, two, one, two].map((who) => who.go(to.host, `${to.pathname}${to.search}`)));
  assert.deepEqual(came.map(({ status }) => status).sort(), [200, 403, 403, 403]);
  const late = new URL(await wordAgain());
  await world.later(MINUTE + 1000);
  assert.equal((await one.go(late.host, `${late.pathname}${late.search}`)).status, 403);
  const out = await visitorOf(world).go(inside.host, '/trial');
  assert.deepEqual([out.status, /Ask for a new link/.test(out.text)], [401, true]);
  assert.match(String(inside.visitor.cookie(inside.host)), /^ameen_trial=[\w-]{43}$/);
});

test('the person ends the trial with a box ticked, and everything of it is closed at once', async (t) => {
  const world = await trialWorld(t);
  const inside = await comesIn(world);
  const { visitor, host, id } = inside;
  const token = await chatWord(inside);
  const notSure = await visitor.press(host, '/trial/end', { lang: 'en' });
  assert.deepEqual([notSure.status, /tick the box/.test(notSure.text), (await visitor.go(host, '/trial')).status], [400, true, 200]);
  assert.equal((await visitorOf(world).press(host, '/trial/end', { lang: 'en', sure: 'yes' })).status, 401);
  const ended = await visitor.press(host, '/trial/end', { lang: 'en', sure: 'yes' });
  assert.deepEqual([ended.status, /Your trial has ended/.test(ended.text)], [200, true]);
  assert.deepEqual([(await visitor.go(host, '/trial')).status, (await says(world, inside, token, '/v1/disclosure', {})).status], [404, 404]);
  await world.later(16 * MINUTE);
  await world.trials.tend(() => false);
  assert.deepEqual([await world.left(), await world.kept(id)], [{ records: 0, places: 0, addresses: 0, tenants: [] }, '[]']);
});

test('closed and full are said in words, in the language of the page, and one network cannot press for ever', async (t) => {
  const world = await trialWorld(t, { signUp: { atOnce: 1, perNetwork: 2 } });
  await comesIn(world);
  const visitor = visitorOf(world);
  assert.match((await visitor.press(SIGN_UP_HOST, '/sign-up', { address: 'two@visitors.example', pack: 'bank', lang: 'ar' })).text, /كل الأماكن مشغولة/);
  const third = await visitor.press(SIGN_UP_HOST, '/sign-up', { address: 'two@visitors.example', pack: 'bank', lang: 'en' });
  assert.deepEqual([third.status, /from your network/.test(third.text)], [429, true]);
  await world.ok('ameen-platform', 'demo-owner', '/platform/trials/sign-up/close', { body: { reason: 'enough' } });
  const closed = await visitor.go(SIGN_UP_HOST, '/sign-up');
  assert.deepEqual([/cannot be made/.test(closed.text), closed.text.includes('<form')], [true, false]);
  await world.later(HOUR);
  // Two minutes' worth at most, if one of them ends meanwhile.
  let served = 0;
  while (served < 130 && (await visitor.go(SIGN_UP_HOST, '/sign-up')).status === 200) served += 1;
  assert.ok(served >= 60 && served <= 120, `${served} pages`);
});

test('without the settings there is no page, and no host of a trial', async (t) => {
  const world = await trialWorld(t, { open: false, settings: { signUp: undefined } });
  for (const host of [SIGN_UP_HOST, `trial-aaaaaaaaaaaaaaaa.${TRIALS}`]) for (const path of ['/sign-up', '/trial', '/admin/session']) assert.equal((await visitorOf(world).go(host, path)).status, 404);
  assert.deepEqual([(await world.ok('ameen-platform', 'demo-owner', '/platform/trials')).signUp.configured], [false]);
});
