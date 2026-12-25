/** The files of the console, as `vite build` leaves them. Read once, at start, into a fixed list, like those of the widget. */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { SAFE_HEADERS, sendJson } from './reply.js';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.(js|css)$/;
const TYPES: Readonly<Record<string, string>> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const MAX_BYTES = 2 * 1024 * 1024;
const PATH = '/admin/assets/';

/** Nothing inline, nothing from elsewhere, and nobody may put the console into a frame. */
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types";

export interface ConsoleAssets {
  readonly ready: boolean;
  serve(path: string, response: ServerResponse): boolean;
  page(response: ServerResponse): void;
}

export async function loadConsole(directory: string): Promise<ConsoleAssets> {
  const files = new Map<string, Buffer>();
  const names = await readdir(join(directory, 'assets')).catch((): string[] => []);
  for (const name of names.filter((one) => NAME.test(one))) {
    const bytes = await readFile(join(directory, 'assets', name));
    if (bytes.byteLength <= MAX_BYTES) files.set(name, bytes);
  }
  const html = await readFile(join(directory, 'index.html')).catch(() => undefined);
  const ready = html !== undefined && files.size > 0;
  return {
    ready,
    serve(path, response) {
      const bytes = ready && path.startsWith(PATH) ? files.get(path.slice(PATH.length)) : undefined;
      if (!bytes) return false;
      // The name holds a digest of the content, so the content under it never changes.
      response.writeHead(200, { ...SAFE_HEADERS, 'content-type': TYPES[path.slice(path.lastIndexOf('.') + 1)] as string, 'content-length': String(bytes.byteLength), 'cache-control': 'public, max-age=31536000, immutable' });
      response.end(bytes);
      return true;
    },
    page(response) {
      if (!html || !ready) return sendJson(response, 404, { error: { code: 'not_found', message: 'The console is not installed here.', retryable: false } });
      response.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-length': String(html.byteLength), 'content-security-policy': POLICY, 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', 'permissions-policy': 'camera=(), geolocation=(), microphone=()' });
      response.end(html);
    },
  };
}
