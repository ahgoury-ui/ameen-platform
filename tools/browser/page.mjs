/**
 * One page as somebody uses it: with a mouse and a keyboard, finding things by the name that is read
 * out for them. What a page or one of its frames complains about in the console is kept in `problems`.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { IN_PAGE } from './in-page.mjs';

const WAITS_MS = 20_000;
/** For what a browser does by itself, between two steps of a person. */
const AT_ONCE_MS = 5000;
/** How many times slower than this computer a page runs: what waits for too little shows itself. */
const SLOWER = Number(process.env['BROWSER_SLOWER'] ?? 1);
const KEYS = Object.freeze(/** @type {Record<string, { code: string, windowsVirtualKeyCode: number, text?: string }>} */ ({
  Tab: { code: 'Tab', windowsVirtualKeyCode: 9 }, Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
  ' ': { code: 'Space', windowsVirtualKeyCode: 32, text: ' ' }, ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 },
}));

/** What a browser reports of every first visit: the console asks who is here before anybody has signed in, and no page here has an icon. */
const EXPECTED = [/status of 401 .*\/admin\/api\/(?:platform\/)?me$/, /status of 404 .*\/favicon\.ico$/];

/** @typedef {import('./wire.mjs').Wire} Wire */
/** @typedef {{ role?: string, name?: string | RegExp, exact?: boolean, within?: string, containing?: string, nth?: number }} Wanted within: a selector of what holds it; containing: a text that is in there */

/** What runs in a page or in a frame of it. */
export class Place {
  /** @param {Page | undefined} page @param {Wire} wire @param {string} session */
  constructor(page, wire, session) {
    this.page = page ?? /** @type {Page} */ (/** @type {unknown} */ (this));
    this.wire = wire;
    this.session = session;
  }

  /** Runs a function in the page, with arguments that are JSON. @template T @param {(...args: any[]) => T} work @param {...unknown} args @returns {Promise<Awaited<T>>} */
  async evaluate(work, ...args) {
    const expression = `(() => { ${IN_PAGE}\nreturn (${String(work)})(...${JSON.stringify(args)}); })()`;
    const { result, exceptionDetails } = await this.wire.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, this.session);
    if (exceptionDetails) throw new Error(`in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  }

  /** Asks again until there is an answer that is not nothing. While a page is changed for another, there is none. @template T @param {string} what @param {() => Promise<T>} ask @returns {Promise<NonNullable<T>>} */
  async until(what, ask, within = WAITS_MS) {
    let last = '';
    for (const deadline = Date.now() + within; Date.now() < deadline; await sleep(50)) {
      try {
        const found = await ask();
        if (found) return /** @type {NonNullable<T>} */ (found);
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
    }
    throw new Error(`never: ${what}${last === '' ? '' : ` (${last})`}\n${await this.state()}`);
  }

  /** What a failure needs to be understood: what is shown, and who has the keyboard and what is in the field, in the page and in the frame. @returns {Promise<string>} */
  async state() {
    const has = (/** @type {Place} */ place) => place.evaluate(() => {
      const one = /** @type {HTMLInputElement | null} */ (document.activeElement);
      const fields = [...document.querySelectorAll('textarea, input:not([type="password"])')].slice(0, 5).map((field) => JSON.stringify(/** @type {HTMLInputElement} */ (field).value.slice(0, 80)));
      return `${document.hasFocus() ? 'the keyboard is here' : 'the keyboard is elsewhere'}, at ${one ? one.outerHTML.slice(0, 160) : 'nothing'}; in the fields: ${fields.join(', ') || 'there are none'}`;
    }).catch((/** @type {Error} */ error) => `it does not answer: ${error.message}`);
    const shown = await this.evaluate(() => `${location.href}\n${/** @type {HTMLElement} */ (document.querySelector('dialog[open], main') ?? document.body)?.innerText.slice(0, 1500)}`).catch(() => 'nothing');
    return `the page shows: ${shown}\nhere: ${await has(this)}${/** @type {Place} */ (this.page) === this ? '' : `\nin the page around it: ${await has(this.page)}`}`;
  }

  /** Waits for a text that can be seen. @param {string | RegExp} text @param {string} [within] a selector */
  async sees(text, within = 'body') {
    await this.until(`the text ${text}`, async () => {
      const shown = await this.text(within);
      return typeof text === 'string' ? shown.includes(text) : text.test(shown);
    });
  }

  /** @param {string} [within] @returns {Promise<string>} */
  text(within = 'body') {
    return this.evaluate((selector) => [...document.querySelectorAll(selector)].map((one) => /** @type {HTMLElement} */ (one).innerText).join('\n'), within);
  }

  /** Where the one thing with this role and name is, scrolled into view and at rest. @param {Wanted} wanted */
  find(wanted) {
    const { name, ...rest } = wanted;
    const asked = { ...rest, ...(name instanceof RegExp ? { pattern: name.source, flags: name.flags } : { name }) };
    return this.until(JSON.stringify(asked), () => this.evaluate(async (one) => {
      // @ts-expect-error defined by IN_PAGE
      const place = () => placeOf(one);
      const [before] = [place(), await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))];
      const now = place();
      return before && now && before.x === now.x && before.y === now.y ? now : undefined;
    }, asked));
  }

  /** @param {Wanted} wanted */
  async click(wanted) {
    const { x, y } = await this.find(wanted);
    const at = await this.offset();
    /** @param {'mouseMoved' | 'mousePressed' | 'mouseReleased'} type */
    const mouse = (type) => this.wire.send('Input.dispatchMouseEvent', { type, x: at.x + x, y: at.y + y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }, this.page.session);
    await this.#underTheMouse(mouse, { x, y });
    for (const type of /** @type {const} */ (['mousePressed', 'mouseReleased'])) await mouse(type);
  }

  /**
   * Moves the mouse until this place has seen it where it is meant to press. A frame runs in a
   * process of its own, and the browser decides who gets the mouse. Nothing is pressed meanwhile,
   * and what stays in front of the frame makes this fail.
   * @param {(type: 'mouseMoved') => Promise<unknown>} mouse @param {{ x: number, y: number }} place
   */
  async #underTheMouse(mouse, place) {
    await this.evaluate(() => {
      const kept = /** @type {any} */ (window);
      kept.mouseSeen = undefined;
      kept.mouseHeard ??= (window.addEventListener('mousemove', ({ clientX, clientY }) => (kept.mouseSeen = { x: clientX, y: clientY }), true), true);
    });
    for (const deadline = Date.now() + AT_ONCE_MS; Date.now() < deadline; await sleep(20)) {
      await mouse('mouseMoved');
      const seen = await this.evaluate(() => /** @type {any} */ (window).mouseSeen);
      if (seen && Math.abs(seen.x - place.x) < 2 && Math.abs(seen.y - place.y) < 2) return;
    }
    throw new Error(`the mouse does not reach ${Math.round(place.x)},${Math.round(place.y)}: something is in front of it\n${await this.state()}`);
  }

  /** Clicks a field, takes out what is in it and types. @param {Wanted} wanted @param {string} text */
  async fill(wanted, text) {
    await this.click(wanted);
    const { name, ...rest } = wanted;
    const asked = { ...rest, ...(name instanceof RegExp ? { pattern: name.source, flags: name.flags } : { name }) };
    // The frame has it a moment after the click: the browser moves it there from the page around it.
    const ready = () => this.evaluate((one) => {
      // @ts-expect-error defined by IN_PAGE
      const field = /** @type {HTMLInputElement} */ (elementOf(one));
      if (!document.hasFocus() || document.activeElement !== field) return false;
      field.select?.();
      return true;
    }, asked);
    for (const deadline = Date.now() + AT_ONCE_MS; !(await ready()); await sleep(20)) {
      if (Date.now() > deadline) throw new Error(`the field ${JSON.stringify(asked)} was clicked and does not have the keyboard\n${await this.state()}`);
    }
    await this.type(text);
    const holds = await this.evaluate(() => /** @type {HTMLInputElement} */ (document.activeElement).value);
    if (holds !== text) throw new Error(`the field ${JSON.stringify(asked)} did not take ${JSON.stringify(text)}\n${await this.state()}`);
  }

  /** @param {string} text */
  async type(text) {
    await this.wire.send('Input.insertText', { text }, this.session);
  }

  /** Chooses in a list, as the keyboard does. @param {Wanted} wanted @param {string} value */
  async choose(wanted, value) {
    await this.find({ role: 'combobox', ...wanted });
    await this.evaluate((one, chosen) => {
      // @ts-expect-error defined by IN_PAGE
      const list = /** @type {HTMLSelectElement} */ (elementOf(one));
      if (![...list.options].some((option) => option.value === chosen)) throw new Error(`no ${chosen} among ${[...list.options].map((option) => option.value).join()}`);
      // As React hears it: through the setter of the browser and an event.
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(list, chosen);
      list.dispatchEvent(new Event('change', { bubbles: true }));
    }, { role: 'combobox', ...wanted }, value);
  }

  /** Gives a file to a field, as whoever has chosen it. @param {string} name of the field @param {string} path */
  async upload(name, path) {
    const { result } = await this.wire.send('Runtime.evaluate', { expression: `document.querySelector('input[type="file"][name="${name}"]')` }, this.session);
    if (result.objectId === undefined) throw new Error(`no field for a file: ${name}`);
    await this.wire.send('DOM.setFileInputFiles', { files: [path], objectId: result.objectId }, this.session);
  }

  /** @param {string} key @param {{ shift?: boolean }} [options] */
  async press(key, { shift = false } = {}) {
    const known = KEYS[key];
    if (!known) throw new Error(`no such key here: ${key}`);
    for (const type of ['keyDown', 'keyUp']) await this.wire.send('Input.dispatchKeyEvent', { type, key, modifiers: shift ? 8 : 0, ...known, ...(type === 'keyUp' ? { text: undefined } : {}) }, this.session);
  }

  /** What has the keyboard now: its role and its name. @returns {Promise<{ role: string, name: string, seen: boolean }>} */
  focused() {
    return this.evaluate(() => {
      // @ts-expect-error defined by IN_PAGE
      return describe(document.activeElement);
    });
  }

  /** What is wrong with how it looks, for whoever has to read it. @param {{ rightToLeft: boolean }} expected @returns {Promise<string[]>} */
  faults(expected) {
    return this.evaluate((one) => {
      // @ts-expect-error defined by IN_PAGE
      return faultsOf(one);
    }, expected);
  }

  /** Where this place begins in its page. @returns {Promise<{ x: number, y: number }>} */
  async offset() {
    return { x: 0, y: 0 };
  }
}

export class Page extends Place {
  /** What the browser's console said that is an error or a warning, or was refused. @type {string[]} */
  problems = [];
  /** What the page asked in a box of the browser. Each is answered with yes. @type {string[]} */
  asked = [];
  /** @type {Map<string, { url: string, targetId: string }>} */
  #frames = new Map();
  context = '';

  /** @param {Wire} wire @param {string} session @param {{ context: string, width: number, height: number }} options */
  static async attach(wire, session, { context, width, height }) {
    const page = new Page(undefined, wire, session);
    page.context = context;
    wire.on('Target.attachedToTarget', ({ sessionId, targetInfo }, from) => {
      if (from !== undefined && (from === session || page.#frames.has(from))) void page.#adopt(sessionId, targetInfo).catch(() => undefined);
    });
    wire.on('Target.detachedFromTarget', ({ sessionId }) => void page.#frames.delete(sessionId));
    wire.on('Target.targetInfoChanged', ({ targetInfo }) => {
      for (const frame of page.#frames.values()) if (frame.targetId === targetInfo.targetId) frame.url = targetInfo.url;
    });
    page.#listen();
    await wire.send('Target.setDiscoverTargets', { discover: true });
    await page.#prepare(session);
    await page.resize(width, height);
    if (SLOWER > 1) await wire.send('Emulation.setCPUThrottlingRate', { rate: SLOWER }, session);
    return page;
  }

  /** @param {string} session */
  async #prepare(session) {
    for (const [method, params] of /** @type {[string, object][]} */ ([['Runtime.enable', {}], ['Log.enable', {}], ['Page.enable', {}], ['Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }]])) await this.wire.send(method, params, session);
  }

  /** @param {string} session @param {{ type: string, url: string, targetId: string }} target */
  async #adopt(session, { type, url, targetId }) {
    if (type === 'iframe') {
      this.#frames.set(session, { url, targetId });
      await this.#prepare(session);
    }
    await this.wire.send('Runtime.runIfWaitingForDebugger', {}, session);
  }

  #listen() {
    /** @param {(params: any) => string | undefined} said @returns {import('./wire.mjs').Listener} */
    const keep = (said) => (params, session) => {
      if (session !== this.session && !this.#frames.has(String(session))) return;
      const problem = said(params);
      if (problem !== undefined && !EXPECTED.some((one) => one.test(problem))) this.problems.push(problem);
    };
    this.wire.on('Page.javascriptDialogOpening', ({ message }, session) => {
      if (session !== this.session) return;
      this.asked.push(message);
      void this.wire.send('Page.handleJavaScriptDialog', { accept: true }, session).catch(() => undefined);
    });
    this.wire.on('Runtime.exceptionThrown', keep(({ exceptionDetails: { exception, text } }) => `exception: ${exception?.description ?? text}`));
    this.wire.on('Runtime.consoleAPICalled', keep(({ type, args }) => (type === 'error' || type === 'warning' ? `${type}: ${args.map((/** @type {any} */ arg) => arg.value ?? arg.description).join(' ')}` : undefined)));
    this.wire.on('Log.entryAdded', keep(({ entry: { level, text, url = '' } }) => (level === 'error' || level === 'warning' ? `${level}: ${text} ${url}` : undefined)));
  }

  /** @param {number} width @param {number} height */
  async resize(width, height) {
    await this.wire.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, this.session);
  }

  /** @param {string} url */
  async goto(url) {
    const { errorText } = await this.wire.send('Page.navigate', { url }, this.session);
    if (errorText) throw new Error(`${url}: ${errorText}`);
    await this.until(`${url} is loaded`, () => this.evaluate((wanted) => document.readyState === 'complete' && (wanted.includes('#') || location.href !== 'about:blank'), url));
  }

  /** The frame whose address matches, wherever the browser runs it. @param {RegExp} url @param {string} selector the element that holds it @returns {Promise<Place>} */
  async frame(url, selector) {
    const session = await this.until(`the frame ${url}`, async () => [...this.#frames].find(([, frame]) => url.test(frame.url))?.[0]);
    const frame = new Place(this, this.wire, session);
    frame.offset = () => this.evaluate((one) => {
      const box = /** @type {Element} */ (document.querySelector(one)).getBoundingClientRect();
      return { x: box.x, y: box.y };
    }, selector);
    return frame;
  }

  /** A picture of what is seen, for whoever looks for a fault. @returns {Promise<Buffer>} */
  async picture() {
    return Buffer.from((await this.wire.send('Page.captureScreenshot', { format: 'png' }, this.session)).data, 'base64');
  }
}
