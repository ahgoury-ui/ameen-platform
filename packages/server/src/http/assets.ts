/**
 * The files of the widget. They are read once, at start, into a fixed list: a request can name one
 * of them and nothing else, so no path of a request ever reaches the file system.
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { SAFE_HEADERS, sendJson } from './reply.js';

const NAME = /^[a-z][a-z0-9-]{0,40}\.(js|css)$/;
const TYPES: Readonly<Record<string, string>> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const LOADER = 'widget.js';
const FRAME_SCRIPT = 'frame.js';
const MAX_BYTES = 512 * 1024;

export interface Assets {
  /** Whether the widget is there to be served. */
  readonly ready: boolean;
  /** `path` as the request has it. Returns whether it is one of the widget's files. */
  serve(path: string, response: ServerResponse): boolean;
  /** The page inside the widget's frame, which only the given sites may embed. `microphone`: whether it may ask for one. */
  page(response: ServerResponse, origins: readonly string[], microphone: boolean): void;
}

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chat</title>
<script type="module" src="/widget/${FRAME_SCRIPT}"></script>
</head>
<body></body>
</html>
`;

export async function loadAssets(directory: string): Promise<Assets> {
  const files = new Map<string, Buffer>();
  const names = await readdir(directory).catch((): string[] => []);
  for (const name of names.filter((one) => NAME.test(one))) {
    const bytes = await readFile(join(directory, name));
    if (bytes.byteLength <= MAX_BYTES) files.set(name, bytes);
  }
  const ready = files.has(LOADER) && files.has(FRAME_SCRIPT);
  return {
    ready,
    serve(path, response) {
      const name = path === `/${LOADER}` ? LOADER : path.startsWith('/widget/') ? path.slice('/widget/'.length) : '';
      const bytes = ready ? files.get(name) : undefined;
      if (!bytes) return false;
      const type = TYPES[name.slice(name.lastIndexOf('.') + 1)] as string;
      // The loader runs on the sites of tenants; the rest is loaded by the frame alone.
      const policy = name === LOADER ? 'cross-origin' : 'same-origin';
      response.writeHead(200, { ...SAFE_HEADERS, 'content-type': type, 'content-length': String(bytes.byteLength), 'cache-control': 'public, max-age=300', 'cross-origin-resource-policy': policy });
      response.end(bytes);
      return true;
    },
    page(response, origins, microphone) {
      if (!ready) return sendJson(response, 404, { error: { code: 'not_found', message: 'The widget is not installed here.', retryable: false } });
      const policy = `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${["'self'", ...origins].join(' ')}`;
      response.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-length': String(Buffer.byteLength(PAGE)), 'content-security-policy': policy, 'permissions-policy': `microphone=${microphone ? '(self)' : '()'}, camera=(), geolocation=()`, 'cross-origin-resource-policy': 'cross-origin' });
      response.end(PAGE);
    },
  };
}
