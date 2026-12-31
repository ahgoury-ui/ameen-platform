/**
 * Speaking in the chat with a real browser: its microphone, its sound and its policies, the server's
 * way to a provider over a real connection, and the section of the console where two people turn it
 * on. The provider is a stand-in on this machine that "hears" what the test lays ready.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { platformScope, tenantScope, withTenant, type Tenant } from '@ameen/kernel';
import { madeUpSound } from '@ameen/server';
import { readWave } from '../../packages/server/src/voice/wav.js';
import { textsFor } from '../../apps/widget/src/texts.js';
import type { Place } from './page.mjs';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, send, settled, type Language } from './world.js';

const SHOP = 'demo-shop';
const CONSOLE = { en: 'demo-hotel', ar: 'demo-clinic' } as const;
const SIGN_IN = { en: 'Sign in as cust-demo', ar: 'الدخول باسم cust-demo' } as const;
const says: string[] = [];
const spoken: { readonly input: string; readonly voice: string }[] = [];
const sounds: { readonly seconds: number; readonly silent: boolean }[] = [];
const provider = createServer(async (request, response) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  const body = Buffer.concat(parts);
  if (request.url === '/v1/audio/speech') {
    spoken.push(JSON.parse(body.toString('utf8')));
    response.end(madeUpSound({ text: '' }, 0.3));
    return;
  }
  const form = await new Response(new Uint8Array(body), { headers: { 'content-type': String(request.headers['content-type']) } }).formData();
  const wave = readWave(new Uint8Array(await (form.get('file') as File).arrayBuffer()));
  assert.ok(wave);
  sounds.push(wave);
  response.end(JSON.stringify({ text: says.shift() ?? '', logprobs: [{ logprob: -0.01 }] }));
});
await new Promise<void>((resolve) => void provider.listen(0, '127.0.0.1', resolve));
after(() => void provider.close());
const world = browserWorld(() => ({ settings: { speech: { nearby: { address: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`, hears: { model: 'ear', certainty: 'logprobs' }, speaks: { model: 'mouth', voices: { en: 'calm', ar: 'warm' } } } } } }));

const lines = (chat: Place): Promise<number> => chat.evaluate(() => document.querySelectorAll('article.theirs:not(.platform)').length);
const press = (chat: Place, name: string): Promise<unknown> => chat.click({ role: 'button', name, within: '.voice' });

/** Presses, lets the microphone run for a while, presses again, and waits until the answer was written and spoken. */
async function say(chat: Place, language: Language, text: string): Promise<string> {
  const texts = textsFor(language);
  says.push(text);
  const before = await lines(chat);
  await press(chat, texts.talk);
  await chat.sees(texts.micOn, '.voice');
  // Longer than the time between two beeps of the browser's microphone.
  await new Promise((resolve) => setTimeout(resolve, 1300));
  await press(chat, texts.endTalk);
  await chat.until('it is answered', async () => (await lines(chat)) > before && chat.evaluate(() => document.querySelector('.working')?.textContent === ''));
  await chat.until('it was spoken', () => chat.evaluate((name) => document.querySelector('.voice p')?.textContent === '' && document.querySelector('.voice .talk')?.textContent === name, texts.talk));
  return chat.text('article.theirs:last-of-type');
}

for (const language of LANGUAGES) {
  test(`${language}: a customer agrees, speaks, hears the question and says yes to it, with the microphone on only in between`, { timeout: 180_000 }, async () => {
    const texts = textsFor(language);
    const { modules } = world();
    const scope = tenantScope(SHOP);
    const { tenant } = (await modules.store.platform.tenants.get(platformScope(), scope.tenantId)) as { tenant: Tenant };
    const { on, version } = await modules.voice.settings.view(scope);
    if (!on) await withTenant(tenant, () => modules.voice.settings.set(scope, { provider: 'nearby', minutesPerDay: 60 }, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces: version }));
    sounds.length = 0;

    const { page, chat } = await world().customer(SHOP, language);
    await page.click({ role: 'button', name: SIGN_IN[language] });
    await chat.until('the conversation begins again', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false && document.querySelector('.voice')?.getAttribute('data-state') === 'idle'));
    await press(chat, texts.talk);
    await chat.sees(texts.agree);
    await assertSound(chat, language, `voice-notice-${language}`);
    assert.equal(sounds.length, 0);
    await chat.click({ role: 'button', name: texts.agree });
    await chat.sees(texts.canTalk);
    assert.equal((await chat.focused()).name, texts.talk, 'the keyboard is on the button that comes next');

    const asked = await say(chat, language, 'cancel order DS-20417');
    assert.match(asked, /DS-20417/);
    assert.ok(sounds.at(-1)?.silent === false && (sounds.at(-1)?.seconds ?? 0) > 0.8, `the beep of the microphone came through: ${JSON.stringify(sounds)}`);
    assert.match(spoken.at(-1)?.input ?? '', /D S, 2 0 4 1 7/);
    assert.equal(spoken.at(-1)?.voice, language === 'en' ? 'calm' : 'warm');
    await assertSound(chat, language, `voice-asked-${language}`);
    const cancelled = async (): Promise<number> => (await modules.trust.ledger.read(scope, { limit: 1000 })).records.filter(({ kind, body }) => kind === 'receipt' && body['requestedActionId'] === 'orders.cancel_order' && body['outcome'] === 'executed').length;
    const before = await cancelled();
    await say(chat, language, 'yes');
    assert.equal(await cancelled(), before + 1);

    await press(chat, texts.talk);
    await chat.sees(texts.micOn, '.voice');
    await assertSound(chat, language, `voice-on-${language}`);
    const heard = sounds.length;
    await chat.click({ role: 'button', name: texts.close });
    await page.until('it is closed', () => page.evaluate(() => getComputedStyle(document.querySelector('iframe')!).display === 'none'));
    await chat.until('the microphone is off', () => chat.evaluate(() => document.querySelector('.voice')?.getAttribute('data-state') === 'idle'));
    assert.equal(sounds.length, heard, 'nothing of it was sent');
  });

  test(`${language}: two people turn the voice on, who decides reads what passes through the provider, and one person turns it off`, { timeout: 180_000 }, async () => {
    const texts = TEXTS[language];
    const where = CONSOLE[language];
    const maker = await world().staff(where, 'demo-admin', language);
    await goTo(maker, language, 's.voice');
    await maker.sees('nearby', 'main');
    assert.equal((await maker.text('main')).includes(texts['a.voiceOff']), false, 'what is off cannot be turned off');
    await maker.click({ role: 'button', name: texts['a.setVoice'], within: 'main' });
    await maker.fill({ role: 'textbox', name: texts['l.speechProvider'], within: 'dialog[open]' }, 'nearby');
    await maker.fill({ role: 'textbox', name: texts['l.minutesPerDay'], within: 'dialog[open]' }, '60');
    await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'customers ask for it');
    await assertSound(maker, language, `voice-form-${language}`);
    await send(maker, language, 'u.waits');
    await agreeAndApply(world(), language, { maker, where, checker: 'demo-privacy', look: async (page) => {
      await page.sees(world().modules.voice.passes[language] as string, 'dialog[open]');
      await assertSound(page, language, `voice-decide-${language}`);
    } });
    // The list of changes is read again and gets shorter, and the page with it: until then the link to press still moves.
    await settled(maker, language, 's.approvals');
    await goTo(maker, language, 's.voice');
    await maker.click({ role: 'button', name: texts['a.voiceOff'], within: 'main' });
    await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'over');
    await send(maker, language, 'u.done');
    assert.equal((await world().modules.voice.settings.view(tenantScope(where))).on, false);
  });
}
