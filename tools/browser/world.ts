/**
 * What a browser test starts from: the real server with the demo tenants and their site, in memory
 * and on free ports, and a browser. Everybody has a page of their own, with cookies of their own.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before } from 'node:test';
import type { PictureReader } from '@ameen/knowledge';
import { startServer, type PlatformServer, type ServerOptions } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { fakePictures } from '../../packages/server/tests/picture-kit.js';
import { Browser } from './browser.mjs';
import type { Page, Place } from './page.mjs';
import { ar } from '../../apps/console/src/texts/ar.js';
import { en, type Texts } from '../../apps/console/src/texts/en.js';
import { findBrowser } from '../lib/find-browser.mjs';
import { openDemoSite } from '../lib/demo-site.mjs';
import { CONSOLE_HOST } from '../lib/demo-staff.mjs';
import { ROOT } from '../tests/server-helpers.js';

export type Language = 'en' | 'ar';
export const LANGUAGES: readonly Language[] = ['en', 'ar'];
export const TEXTS: Readonly<Record<Language, Texts>> = { en, ar };
export const PLATFORM = 'platform';

/** The button of the chat, in the words of the widget. */
const CHAT: Readonly<Record<Language, string>> = { en: 'Chat', ar: 'محادثة' };

/** What a picture given to the knowledge says, whichever it is. */
export const PICTURED = ['Gift wrapping costs [30] riyals', 'Engraving costs [15] riyals', 'Express wrapping costs # riyals'];

export interface BrowserWorld {
  /** The server the pages talk to, for what no page is about. */
  readonly modules: PlatformServer['modules'];
  readonly port: number;
  readonly site: string;
  page(options?: Parameters<Browser['newPage']>[0]): Promise<Page>;
  /** The page of a tenant as its customers see it, with the chat open. */
  customer(tenant: string, language?: Language, options?: Parameters<Browser['newPage']>[0]): Promise<{ readonly page: Page; readonly chat: Place }>;
  /** A page in which somebody has signed in to the console of a tenant or of the platform, through the pages as they are. */
  staff(where: string, who: string, language?: Language, options?: Parameters<Browser['newPage']>[0]): Promise<Page>;
}

export const consoleOf = (world: Pick<BrowserWorld, 'port'>, where: string): string => `http://${where === PLATFORM ? CONSOLE_HOST : `${where}.localhost`}:${world.port}/admin`;

/** A stand-in for the reader of pictures, whose pages have the size that the places of its words speak of. The reader itself has tests of its own. */
function blankPages(): PictureReader {
  const { languages, read } = fakePictures({ 1: PICTURED });
  const shown = { wide: 1000, high: 500, shades: Buffer.alloc(500 * 500, 0xff).toString('base64') };
  return { languages, read: async (...asked) => ({ ...((await read(...asked)) as object), shown }) };
}

/** What a file needs of its server beyond the demo. */
export type More = Pick<ServerOptions, 'fetcher' | 'environment' | 'clock'> & { readonly config?: Record<string, unknown>; readonly settings?: Record<string, unknown>; /** With a telephone that writes to the tenants. */ readonly whatsapp?: boolean; /** With one that calls them. */ readonly calls?: boolean; /** With a page on which anybody makes a trial. */ readonly signUp?: boolean };

async function open({ config, settings, whatsapp = false, calls = false, signUp = false, environment, ...more }: More): Promise<{ readonly world: BrowserWorld; close(): Promise<void> }> {
  const path = findBrowser();
  assert.ok(path, 'there is no browser on this machine; tools/run-browser-tests.mjs looks for one first');
  for (const built of ['apps/widget/dist/frame.js', 'apps/console/dist/index.html']) assert.ok(existsSync(join(ROOT, built)), `${built} is not built: npm run test:browser builds it`);
  const close: (() => Promise<unknown>)[] = [];
  try {
    const site = await openDemoSite(0, undefined, { whatsapp, calls, signUp });
    const server = await startServer({
      config: { ...config, environment: 'test', packs: { directory: join(ROOT, 'packs') }, server: { port: 0, shutdownGraceMs: 5000, widgetDirectory: join(ROOT, 'apps/widget/dist'), consoleDirectory: join(ROOT, 'apps/console/dist') } },
      ...more, environment: { ...environment, ...site.environment }, hooks: PACK_HOOKS, log: () => undefined, settings: { ...site.settings, ...settings }, pictures: blankPages(),
    });
    close.push(() => server.stop());
    await site.seed(server);
    const browser = await Browser.start(path);
    close.unshift(() => browser.close());
    const world: BrowserWorld = {
      modules: server.modules, port: server.address.port, site: site.url,
      page: (options) => browser.newPage(options),
      async customer(tenant, language = 'en', options) {
        const page = await browser.newPage(options);
        await page.goto(`${site.url}/${tenant}?lang=${language}`);
        await page.click({ role: 'button', name: CHAT[language] });
        const chat = await page.frame(/\/widget$/, 'iframe');
        await chat.until('the conversation is open', () => chat.evaluate(() => document.querySelector('.notice')?.textContent !== '' && document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));
        return { page, chat };
      },
      async staff(where, who, language = 'en', options) {
        const page = await browser.newPage(options);
        await page.goto(consoleOf(world, where));
        await page.choose({ within: '.language' }, language);
        await page.click({ role: 'link', within: 'main' });
        await page.click({ role: 'button', name: who });
        await page.find({ role: 'heading', within: 'main' });
        return page;
      },
    };
    return { world, close: async () => { for (const one of close) await one(); } };
  } catch (error) {
    for (const one of close) await one();
    throw error;
  }
}

/** One world for the tests of a file. */
export function browserWorld(more: () => More = () => ({})): () => BrowserWorld {
  let opened: Awaited<ReturnType<typeof open>> | undefined;
  before(async () => void (opened = await open(more())), { timeout: 180_000 });
  after(() => opened?.close(), { timeout: 60_000 });
  return () => {
    assert.ok(opened);
    return opened.world;
  };
}

/** Where pictures of the pages go for a person to look at, when BROWSER_PICTURES names a directory. */
export async function keepPicture(page: Page, name: string): Promise<void> {
  const directory = process.env['BROWSER_PICTURES'];
  if (directory === undefined) return;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `${name}.png`), await page.picture());
}

/** Nothing about the page is wrong for whoever reads it, and the browser has nothing to complain about. */
export async function assertSound(place: Place, language: Language, name: string): Promise<void> {
  await keepPicture(place.page, name);
  const faults = await place.faults({ rightToLeft: language === 'ar' });
  assert.deepEqual([...faults, ...place.page.problems], [], name);
}

/** Goes to a section of a console by its link in the menu, and waits until everything in it was read. */
export async function goTo(page: Page, language: Language, title: keyof Texts): Promise<void> {
  await page.click({ role: 'link', name: TEXTS[language][title], within: '.shell > nav' });
  await settled(page, language, title);
}

/** Nothing is being read any more. */
export async function settled(page: Page, language: Language, title?: keyof Texts): Promise<void> {
  const texts = TEXTS[language];
  await page.until('everything was read', () => page.evaluate((waits, heading) => {
    const shown = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.querySelector('main');
    const words = [...(shown?.querySelectorAll('p') ?? [])].map((one) => one.textContent);
    // What is read again leaves the old rows there, and nothing of them can be pressed.
    const old = shown?.querySelector('tbody [aria-disabled="true"]') ?? null;
    return shown !== null && old === null && !words.some((one) => waits.includes(one)) && (heading === null || document.querySelector('main h1')?.textContent === heading);
  }, [texts['u.loading'], texts['u.sending']], title === undefined ? null : texts[title]));
}

/** A dialog that was asked for is there, with everything it has to show. Until then what is settled is the page behind it. */
export async function opened(page: Page, language: Language): Promise<void> {
  await page.until('the dialog shows what it is about', () => page.evaluate(() => document.querySelector('dialog[open] .buttons') !== null));
  await settled(page, language);
}

/** A customer who signed in asks this, one time after the other, and gets an answer each time. */
export async function asks(world: BrowserWorld, text: string, times = 1): Promise<void> {
  const { page: shop, chat } = await world.customer('demo-shop', 'en');
  await shop.click({ role: 'button', name: /cust-demo/ });
  for (let index = 0; index < times; index += 1) {
    await chat.until('one can write', () => chat.evaluate(() => document.querySelector<HTMLButtonElement>('.write button')?.disabled === false));
    await chat.fill({ role: 'textbox', within: '.write' }, text);
    await chat.press('Enter');
    await chat.until('an answer', () => chat.evaluate((count) => document.querySelectorAll('article.theirs').length === count, index + 1));
  }
}

/** Presses the button with which a form is sent, and gives what is said then. */
export async function send(page: Page, language: Language, said: keyof Texts = 'u.done'): Promise<void> {
  await page.click({ role: 'button', name: TEXTS[language]['u.send'], within: 'dialog[open]' });
  await page.sees(TEXTS[language][said], 'dialog[open]');
  await page.click({ role: 'button', name: TEXTS[language]['u.close'], within: 'dialog[open]' });
}

/** A second person looks at the newest change that waits, and agrees; the first one carries it out. */
export async function agreeAndApply(world: BrowserWorld, language: Language, { maker, where, checker, title = 's.approvals', look }: { readonly maker: Page; readonly where: string; readonly checker: string; readonly title?: keyof Texts; readonly look?: (page: Page) => Promise<void> }): Promise<void> {
  const texts = TEXTS[language];
  const second = await world.staff(where, checker, language);
  await goTo(second, language, title);
  await second.click({ role: 'button', name: `${texts['a.decide']}:`, exact: false, within: 'main' });
  await opened(second, language);
  await look?.(second);
  await second.choose({ name: texts['l.approve'], within: 'dialog[open]' }, 'yes');
  await send(second, language);
  await goTo(maker, language, title);
  await maker.click({ role: 'button', name: `${texts['a.apply']}:`, exact: false, within: 'main' });
  await opened(maker, language);
  await maker.click({ role: 'button', name: texts['a.apply'], within: 'dialog[open]' });
  await maker.sees(texts['u.done'], 'dialog[open]');
  await maker.click({ role: 'button', name: texts['u.close'], within: 'dialog[open]' });
  // The list is read again now and changes its height, and the menu beside it moves: a click meant for one section would land on the next.
  await settled(maker, language);
}
