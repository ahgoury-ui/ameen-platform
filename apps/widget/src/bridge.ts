/**
 * What the frame and the page around it say to each other. The frame hears only its parent, and
 * tells it nothing about the conversation: that it is ready, that it wants to be hidden, and that
 * it needs a token. The page gives the locale and the token, which stays in the frame's memory.
 */
const TOKEN_WITHIN_MS = 10_000;

export interface Start {
  readonly locale: string | undefined;
  /** What the page suggests to ask first. It is written in the field, and the customer sends it or does not. */
  readonly question?: string;
}

export interface BridgeOptions {
  readonly window: Window;
  /** The page is there. Called again when somebody signed in or out. */
  readonly onStart: (start: Start) => void;
  readonly onShown: () => void;
  /** Nobody sees the frame any more. */
  readonly onHidden: () => void;
}

export interface Bridge {
  token(renew: boolean): Promise<string | undefined>;
  close(): void;
}

const textOf = (value: unknown, pattern: RegExp): string | undefined => (typeof value === 'string' && pattern.test(value) ? value : undefined);

export function createBridge({ window, onStart, onShown, onHidden }: BridgeOptions): Bridge {
  const { parent } = window;
  let page: string | undefined;
  let signsIn = false;
  let known: string | undefined;
  let waiting: ((token: string | undefined) => void)[] = [];
  const tell = (type: string, to: string): void => parent.postMessage({ type }, to);
  const settle = (token: string | undefined): void => {
    known = token;
    for (const resolve of waiting.splice(0)) resolve(token);
  };
  window.addEventListener('message', (event) => {
    if (parent === window || event.source !== parent) return;
    const data = (typeof event.data === 'object' && event.data !== null ? event.data : {}) as Record<string, unknown>;
    // The first page that starts the frame is the one it belongs to.
    if (page !== undefined && event.origin !== page) return;
    if (data['type'] === 'ameen:start') {
      page = event.origin;
      signsIn = data['signsIn'] === true;
      settle(undefined);
      const question = textOf(data['question'], /^[^\p{Cc}]{1,300}$/u);
      onStart({ locale: textOf(data['locale'], /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,4}$/), ...(question === undefined ? {} : { question }) });
    } else if (page !== undefined && data['type'] === 'ameen:token') settle(textOf(data['token'], /^[\x21-\x7e]{1,8192}$/));
    else if (page !== undefined && data['type'] === 'ameen:shown') onShown();
    else if (page !== undefined && data['type'] === 'ameen:hidden') onHidden();
  });
  // Any page may learn that the frame has loaded; which pages may hold the frame at all is decided by the server.
  if (parent !== window) tell('ameen:ready', '*');
  return {
    token(renew) {
      if (!signsIn || page === undefined || (known !== undefined && !renew)) return Promise.resolve(known);
      const to = page;
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => settle(undefined), TOKEN_WITHIN_MS);
        waiting = [...waiting, (token) => {
          window.clearTimeout(timer);
          resolve(token);
        }];
        tell('ameen:token', to);
      });
    },
    close: () => {
      if (page !== undefined) tell('ameen:close', page);
    },
  };
}
