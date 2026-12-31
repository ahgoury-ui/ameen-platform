/** What an auditor sees, from the receipts to a pack of evidence that is saved and checked, in both languages and changing nothing. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyParcel } from '@ameen/trust';
import type { Page } from './page.mjs';
import { LANGUAGES, TEXTS, agreeAndApply, assertSound, browserWorld, goTo, send, opened, settled } from './world.js';

const TENANT = { en: 'demo-bank', ar: 'demo-hotel' } as const;
const world = browserWorld();

/** Keeps what the page hands to the browser to save, since no file is written in a test. */
const keepFiles = (page: Page): Promise<unknown> => page.evaluate(() => {
  const make = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (content) => {
    void (content as Blob).arrayBuffer().then((bytes) => void ((window as unknown as { kept: string }).kept = btoa([...new Uint8Array(bytes)].map((byte) => String.fromCharCode(byte)).join(''))));
    return make(content);
  };
});

async function saved(page: Page): Promise<Awaited<ReturnType<typeof verifyParcel>>> {
  await page.until('the file was handed over', () => page.evaluate(() => typeof (window as unknown as { kept?: string }).kept === 'string'));
  return verifyParcel(once(new Uint8Array(Buffer.from(await page.evaluate(() => (window as unknown as { kept: string }).kept), 'base64'))), { trustEmbeddedKeys: true });
}

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

for (const language of LANGUAGES) {
  test(`${language}: an auditor reads receipts, clauses with their gaps, and takes a signed pack along`, { timeout: 240_000 }, async () => {
    const texts = TEXTS[language];
    const where = TENANT[language];
    const page = await world().staff(where, 'demo-auditor', language);
    await page.sees(texts['u.readOnly'], 'body');
    // Everything an auditor asks for has a place of its own.
    for (const title of ['s.receipts', 's.approvals', 's.modelEvidence', 's.consent', 's.dataRequests', 's.audit'] as const) {
      await goTo(page, language, title);
      await assertSound(page, language, `evidence-${title.slice(2)}-${language}`);
    }
    await goTo(page, language, 's.evidence');
    await assertSound(page, language, `evidence-${language}`);
    await page.click({ role: 'button', name: `${texts['a.clauses']}: GDPR`, exact: false, within: 'main' });
    await opened(page, language);
    await page.sees(texts['v.fit_not_met'], 'dialog[open]');
    await page.sees(texts['u.sources'], 'dialog[open]');
    await assertSound(page, language, `evidence-clauses-${language}`);
    await page.press('Escape');

    await page.click({ role: 'button', name: texts['a.verify'], within: 'main' });
    await page.sees('"ok": true', 'dialog[open]');
    await page.press('Escape');

    await keepFiles(page);
    await page.click({ role: 'button', name: `${texts['a.makeEvidence']}: GDPR`, exact: false, within: 'main' });
    const today = new Date().toISOString().slice(0, 10);
    await page.fill({ role: 'textbox', name: texts['l.firstDay'], exact: false, within: 'dialog[open]' }, today);
    await page.fill({ role: 'textbox', name: texts['l.lastDay'], exact: false, within: 'dialog[open]' }, today);
    await assertSound(page, language, `evidence-make-${language}`);
    await send(page, language, 'u.fileSaved');
    const result = await saved(page);
    assert.deepEqual([result.ok, result.kind, result.tenantId, result.about['framework']], [true, 'evidence', where, 'gdpr'], JSON.stringify(result.findings));
    // It is on the list and on record.
    await settled(page, language);
    await page.sees('demo-auditor', 'main');
    await goTo(page, language, 's.audit');
    await page.sees('evidence.pack.created', 'main');
  });
  test(`${language}: an administrator asks for everything of the tenant, a second person agrees, and the file is fetched`, { timeout: 240_000 }, async () => {
    const texts = TEXTS[language];
    const where = TENANT[language];
    const page = await world().staff(where, 'demo-admin', language);
    await goTo(page, language, 's.configuration');
    await page.click({ role: 'button', name: texts['a.askArchive'], within: 'main' });
    await page.fill({ role: 'textbox', name: texts['l.reason'], exact: false, within: 'dialog[open]' }, 'the contract ends');
    await assertSound(page, language, `archive-ask-${language}`);
    await send(page, language, 'u.waits');
    await agreeAndApply(world(), language, { maker: page, where, checker: 'demo-privacy' });
    await settled(page, language);
    await keepFiles(page);
    await page.click({ role: 'button', name: `${texts['a.fetchArchive']}:`, exact: false, within: 'main' });
    await assertSound(page, language, `archive-fetch-${language}`);
    await page.click({ role: 'button', name: texts['a.fetchArchive'], within: 'dialog[open]' });
    await page.sees(texts['u.fileSaved'], 'dialog[open]');
    const result = await saved(page);
    assert.deepEqual([result.ok, result.kind, result.tenantId], [true, 'tenant-archive', where], JSON.stringify(result.findings));
  });
}
