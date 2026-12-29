/** The export of security events, asked for by one person, agreed to by another and seen to fail, in either language. The address is one no request may go to, so nothing leaves. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, send, settled } from './world.js';

const TENANT = { en: 'demo-shop', ar: 'demo-hotel' } as const;
const world = browserWorld(() => ({ settings: { tenantSecretPrefixes: { env: '{tenant}_' } }, environment: { 'demo-shop_SIEM': 'x', 'demo-hotel_SIEM': 'x' } }));

for (const language of LANGUAGES) {
  test(`${language}: it is set by two people, says that nothing arrives and why, and is switched off by two`, { timeout: 120_000 }, async () => {
    const texts = TEXTS[language];
    const where = TENANT[language];
    const maker = await world().staff(where, 'demo-security', language);
    await goTo(maker, language, 's.securityExport');
    await maker.sees(texts['v.off'], 'main');
    assert.equal((await maker.text('main')).includes(texts['a.exportOff']), false, 'what is off cannot be switched off');
    await maker.click({ role: 'button', name: texts['a.setExport'], within: 'main' });
    await maker.fill({ role: 'textbox', name: texts['l.sendTo'], within: 'dialog[open]' }, 'https://10.0.0.7/events');
    await maker.fill({ role: 'textbox', name: texts['l.credentialRef'], within: 'dialog[open]' }, `env:${where}_SIEM`);
    await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'to our own watch');
    await assertSound(maker, language, `security-export-form-${language}`);
    await send(maker, language, 'u.waits');
    await agreeAndApply(world(), language, { maker, where, checker: 'demo-risk', look: async (page) => {
      await page.sees('https://10.0.0.7/events', 'dialog[open]');
      await assertSound(page, language, `security-export-decide-${language}`);
    } });
    for (const end = Date.now() + 80_000; ; ) {
      await goTo(maker, language, 's.approvals');
      await goTo(maker, language, 's.securityExport');
      if ((await maker.text('main')).includes('address_refused')) break;
      assert.ok(Date.now() < end, 'the worker tried');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await maker.sees(texts['v.failing'], 'main');
    await assertSound(maker, language, `security-export-${language}`);
    await maker.click({ role: 'button', name: texts['a.exportOff'], within: 'main' });
    await maker.fill({ role: 'textbox', name: texts['l.reason'], within: 'dialog[open]' }, 'moved elsewhere');
    await send(maker, language, 'u.waits');
    await agreeAndApply(world(), language, { maker, where, checker: 'demo-risk' });
    await goTo(maker, language, 's.securityExport');
    await maker.sees(texts['v.off'], 'main');
    await settled(maker, language);
  });
}
