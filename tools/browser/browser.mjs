/**
 * A real browser for tests: Chrome, Chromium or Edge, whichever the machine has, driven over its own
 * debugging protocol with the WebSocket of Node. No package is needed for that (decision 0102). It
 * gets a profile of its own under the temporary directory, and only the process started here is ended.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Page } from './page.mjs';
import { Wire } from './wire.mjs';

const STARTS_WITHIN_MS = 60_000;

/** What the browser does by itself, and what would make two runs differ, is switched off. */
const FLAGS = [
  '--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-default-apps',
  // A microphone that beeps, which the page is given when it asks: no test uses one of the machine.
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--disable-features=Translate,OptimizationHints,MediaRouter', '--metrics-recording-only', '--mute-audio', '--force-device-scale-factor=1', '--force-prefers-reduced-motion', '--lang=en-US', '--password-store=basic', '--use-mock-keychain',
];

export class Browser {
  /** @param {import('node:child_process').ChildProcess} child @param {Wire} wire @param {string} profile */
  constructor(child, wire, profile) {
    this.child = child;
    this.wire = wire;
    this.profile = profile;
  }

  /** @param {string} path */
  static async start(path) {
    const profile = mkdtempSync(join(tmpdir(), 'ameen-browser-'));
    // A container or a runner without user namespaces has no sandbox to offer; only pages of this test are opened there.
    const own = process.env['CI'] !== undefined && process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
    const child = spawn(path, [...FLAGS, ...own, `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', (part) => (said = `${said}${part}`.slice(-4000)));
    let failed = '';
    child.once('error', (error) => (failed = error.message));
    const file = join(profile, 'DevToolsActivePort');
    try {
      for (const deadline = Date.now() + STARTS_WITHIN_MS; ; await sleep(50)) {
        const [port, at] = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
        if (port && at) return new Browser(child, await Wire.open(`ws://127.0.0.1:${port}${at}`), profile);
        if (failed !== '' || child.exitCode !== null || Date.now() > deadline) throw new Error(`the browser did not start: ${failed || said}`);
      }
    } catch (error) {
      await end(child, profile);
      throw error;
    }
  }

  /** A page that shares no cookie with any other, unless one is given to share them with. @param {{ width?: number, height?: number, beside?: Page }} [options] */
  async newPage({ width = 1280, height = 900, beside } = {}) {
    const context = beside?.context ?? (await this.wire.send('Target.createBrowserContext', {})).browserContextId;
    const { targetId } = await this.wire.send('Target.createTarget', { url: 'about:blank', browserContextId: context });
    const { sessionId } = await this.wire.send('Target.attachToTarget', { targetId, flatten: true });
    return Page.attach(this.wire, sessionId, { context, width, height });
  }

  async close() {
    await this.wire.send('Browser.close', {}).catch(() => undefined);
    await end(this.child, this.profile);
  }
}

/** Ends the one process that was started here, and with it its own children. @param {import('node:child_process').ChildProcess} child @param {string} profile */
async function end(child, profile) {
  for (let waited = 0; child.exitCode === null && child.signalCode === null && waited < 5000; waited += 50) await sleep(50);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  // Its children, and whatever looks at new files, let go of the profile a moment after it.
  for (const deadline = Date.now() + 20_000; ; await sleep(250)) {
    try {
      return rmSync(profile, { recursive: true, force: true });
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
  }
}
