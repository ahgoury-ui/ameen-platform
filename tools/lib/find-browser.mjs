/** Which browser this machine has for the tests in tools/browser. */
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** The exit code of a run that tested nothing, because this machine has no browser. */
export const SKIPPED = 3;

/** The browser of this machine, or the one that BROWSER_PATH names. @returns {string | undefined} */
export function findBrowser() {
  const named = process.env['BROWSER_PATH'];
  if (named !== undefined) {
    if (!existsSync(named)) throw new Error(`BROWSER_PATH names no file: ${named}`);
    return named;
  }
  if (process.platform === 'win32') {
    const roots = ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].map((name) => process.env[name]).filter((root) => root !== undefined);
    return ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].flatMap((program) => roots.map((root) => join(root, program))).find((path) => existsSync(path));
  }
  if (process.platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find((path) => existsSync(path));
  const directories = (process.env['PATH'] ?? '').split(delimiter);
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].flatMap((name) => directories.map((directory) => join(directory, name))).find((path) => existsSync(path));
}
