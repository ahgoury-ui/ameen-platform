/** The page inside the frame: puts the parts together. */
import { createBridge } from './bridge.js';
import { Chat } from './chat.js';
import { Client } from './client.js';
import { browserSounds } from './sounds.js';
import { STYLE } from './style.js';

export function startFrame(window: Window & typeof globalThis): void {
  const { document } = window;
  const sheet = new window.CSSStyleSheet();
  sheet.replaceSync(STYLE);
  document.adoptedStyleSheets = [sheet];
  const bridge = createBridge({ window, onStart: ({ locale, question }) => void chat.start(locale, question), onShown: () => chat.focus(), onHidden: () => chat.quiet() });
  const client = new Client({
    fetch: (input, init) => window.fetch(input, init),
    token: (renew) => bridge.token(renew),
    newKey: () => `w-${window.crypto.randomUUID()}`,
    wait: (ms) => new Promise((resolve) => void window.setTimeout(resolve, ms)),
  });
  const sounds = browserSounds(window);
  const chat = new Chat({ document, client, ...(sounds ? { sounds } : {}), onClose: () => bridge.close(), onPaint: ({ fill, on }) => {
    document.documentElement.style.setProperty('--fill', fill);
    document.documentElement.style.setProperty('--on-fill', on);
  } });
  // Opened by itself, without a page around it, there is nobody to sign in with.
  if (window.parent === window) void chat.start(window.navigator.language);
}

if (typeof window !== 'undefined') startFrame(window);
