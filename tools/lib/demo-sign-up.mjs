/**
 * A page to sign up on, on one's own computer and without an account anywhere: letters go into a
 * directory of the system's for temporary files and are shown by the demo's site, and two made-up
 * people of the operator's give trials a plan and open the page, as two real ones would.
 */
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONSOLE_HOST, PLATFORM } from './demo-staff.mjs';
import { send } from './http-client.mjs';

export const SIGN_UP_HOST = 'try.localhost';
/** Enough to look around with, and then nothing more. Made up, as its currency is. */
const PLAN = Object.freeze({ id: 'demo-trial', title: { en: 'Trial', ar: 'تجربة' }, edition: 'cloud', currency: 'XTS', fee: '0', features: [], measures: { turns: { included: 300, above: 'stop' } } });

/** @param {string} text */
const escaped = (text) => text.replace(/[&<>"]/g, (one) => `&#${one.charCodeAt(0)};`);
/** @param {string} letter */
const shown = (letter) => escaped(letter).replace(/^https?:\/\/\S+$/gm, (url) => `<a href="${url}">${url}</a>`);

/** @param {(title: string, body: string, language?: string) => string} page */
export async function createDemoSignUp(page) {
  const directory = await mkdtemp(join(tmpdir(), 'ameen-demo-letters-'));
  return Object.freeze({
    /** `own`: the links lead to the port the server was given. */
    settings: { signUp: { host: SIGN_UP_HOST, trials: 'trials.localhost', port: 'own', packs: ['generic', 'bank', 'hospitality'], mail: { directory } } },
    /** The newest first. */
    async letters() {
      const names = (await readdir(directory)).filter((name) => name.endsWith('.txt')).sort().reverse();
      const all = await Promise.all(names.map((name) => readFile(join(directory, name), 'utf8').catch(() => '')));
      const body = all.map((letter) => `<pre dir="auto" style="white-space: pre-wrap; border: 1px solid; padding: 1rem">${shown(letter)}</pre>`).join('');
      return { status: 200, type: 'text/html', text: page('Letters', `<h1>Letters</h1><p>None of them was sent. Each goes away after about an hour.</p>${body || '<p>There is none yet. Load this page again after you asked for a link.</p>'}`) };
    },
    /** @param {number} port of the API @param {import('./demo-staff.mjs').DemoStaff} staff */
    async open(port, staff) {
      /** @param {string} who @param {string} path @param {unknown} [body] @returns {Promise<any>} */
      const ask = async (who, path, body) => {
        const { status, json, text } = await send({ host: '127.0.0.1', port }, CONSOLE_HOST, `/admin/api/platform${path}`, { token: staff.token(PLATFORM, who), ...(body === undefined ? {} : { body }) });
        if (status !== 200) throw new Error(`the demo could not open the page to sign up on: ${path} ${status} ${text}`);
        return json;
      };
      /** @param {string} path @param {object} body */
      const byTwo = async (path, body) => {
        const { change } = await ask('demo-owner', path, { ...body, reason: 'a demonstration on one computer' });
        await ask('demo-owner-2', `/changes/${change.id}/decision`, { approve: true });
        await ask('demo-owner', `/changes/${change.id}/apply`, {});
      };
      // With a store that stays, this was done the last time.
      if ((await ask('demo-owner', '/trials')).signUp.open) return;
      /** @returns {Promise<number | undefined>} */
      const plan = async () => (await ask('demo-owner', '/plans')).items.find((/** @type {{ id: string }} */ { id }) => id === PLAN.id)?.version;
      if ((await plan()) === undefined) await byTwo('/plans', { plan: PLAN });
      await byTwo('/trials/sign-up', { plan: PLAN.id, version: await plan() });
    },
  });
}
