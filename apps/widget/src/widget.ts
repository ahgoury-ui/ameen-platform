/**
 * The one script a site embeds:
 *
 *   <script src="https://<chat host>/widget.js" data-locale="en" async></script>
 *
 * With `data-question`, a first question is written in the field already; nothing is sent for the customer.
 *
 * It adds a button and, once that is pressed, a frame of the chat host. The conversation lives in
 * the frame, out of reach of the site's own scripts. `window.ameenChat` opens, closes, and signs
 * the customer in. Plain script, no module: it finds its own tag. The block keeps its names to itself.
 */
interface AmeenChat {
  open(): void;
  close(): void;
  /** `token` is asked for when the chat needs a token, and again when one has run out. Call this again, or `signOut`, when the person changes. */
  signIn(token: TokenSource): void;
  signOut(): void;
}

type TokenSource = () => string | Promise<string>;

{
  const CORNER = { position: 'fixed', 'inset-block-end': '1rem', 'inset-inline-end': '1rem', border: '0' };
  const BUTTON = {
    ...CORNER, 'z-index': '2147483000', 'min-height': '3rem', padding: '0 1.25rem', 'border-radius': '1.5rem', background: '#0b5c8a', color: '#fff',
    font: '600 1rem/1 system-ui, sans-serif', cursor: 'pointer', 'box-shadow': '0 2px 10px rgba(0, 0, 0, .3)',
  };
  const FRAME = {
    ...CORNER, 'z-index': '2147483001', width: 'min(24rem, calc(100vw - 2rem))', height: 'min(40rem, calc(100dvh - 2rem))', 'border-radius': '.75rem',
    background: '#fff', 'box-shadow': '0 4px 24px rgba(0, 0, 0, .35)',
  };
  const styled = <T extends HTMLElement>(made: T, style: Readonly<Record<string, string>>): T => {
    for (const [name, value] of Object.entries(style)) made.style.setProperty(name, value);
    return made;
  };

  class Launcher {
    readonly #home: string;
    readonly #locale: string | undefined;
    readonly #question: string | undefined;
    readonly #label: string;
    readonly #button: HTMLButtonElement;
    #frame: HTMLIFrameElement | undefined;
    #ready = false;
    #shown = false;
    #token: TokenSource | undefined;

    constructor(tag: HTMLScriptElement) {
      this.#home = new URL(tag.src).origin;
      this.#locale = tag.dataset['locale'] ?? (document.documentElement.lang || undefined);
      this.#question = tag.dataset['question'];
      this.#label = tag.dataset['label'] ?? (/^ar\b/i.test(this.#locale ?? '') ? 'محادثة' : 'Chat');
      this.#button = styled(document.createElement('button'), BUTTON);
      this.#button.type = 'button';
      this.#button.textContent = this.#label;
      this.#button.setAttribute('aria-expanded', 'false');
      this.#button.addEventListener('click', () => this.show(true));
      window.addEventListener('message', (event) => this.#hear(event));
    }

    add(): void {
      document.body.append(this.#button);
      window.dispatchEvent(new Event('ameen-chat-ready'));
    }

    signIn(token: TokenSource | undefined): void {
      this.#token = token;
      this.#start();
    }

    show(shown: boolean): void {
      if (!shown && !this.#frame) return;
      this.#shown = shown;
      this.#frame ??= this.#make();
      this.#frame.style.setProperty('display', shown ? 'block' : 'none');
      this.#button.style.setProperty('display', shown ? 'none' : 'block');
      this.#button.setAttribute('aria-expanded', String(shown));
      if (shown) this.#enter();
      else {
        this.#tell({ type: 'ameen:hidden' });
        this.#button.focus();
      }
    }

    /** Hands the keyboard to the frame. A browser lets a frame take it only within a page that gave it. */
    #enter(): void {
      if (!this.#ready) return;
      this.#frame?.focus();
      this.#tell({ type: 'ameen:shown' });
    }

    #make(): HTMLIFrameElement {
      const made = styled(document.createElement('iframe'), FRAME);
      made.title = this.#label;
      made.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox');
      // Only the chat host may ask for it, and its page does so only where the business lets customers speak.
      made.setAttribute('allow', `microphone ${this.#home}`);
      made.setAttribute('referrerpolicy', 'origin');
      made.src = `${this.#home}/widget`;
      document.body.append(made);
      return made;
    }

    /** Only the chat host ever reads what is sent here. */
    #tell(message: Readonly<Record<string, unknown>>): void {
      if (this.#ready) this.#frame?.contentWindow?.postMessage(message, this.#home);
    }

    #start(): void {
      this.#tell({ type: 'ameen:start', signsIn: this.#token !== undefined, ...(this.#locale === undefined ? {} : { locale: this.#locale }), ...(this.#question === undefined ? {} : { question: this.#question }) });
    }

    #hear(event: MessageEvent): void {
      if (!this.#frame || event.source !== this.#frame.contentWindow || event.origin !== this.#home) return;
      const type = typeof event.data === 'object' && event.data !== null ? (event.data as { type?: unknown }).type : undefined;
      if (type === 'ameen:ready') {
        this.#ready = true;
        this.#start();
        // It was opened before it could hear that: whoever pressed the button writes at once.
        if (this.#shown) this.#enter();
      } else if (type === 'ameen:close') this.show(false);
      else if (type === 'ameen:token') void this.#giveToken();
    }

    async #giveToken(): Promise<void> {
      const asked = this.#token;
      let token: string | undefined;
      try {
        token = await asked?.();
      } catch {
        // Without a token the chat goes on as with somebody who has not signed in.
      }
      // Somebody else signed in meanwhile: this token is not theirs.
      if (asked === this.#token) this.#tell({ type: 'ameen:token', ...(token === undefined ? {} : { token }) });
    }
  }

  const site = window as Window & { ameenChat?: AmeenChat };
  const tag = document.currentScript;
  // A second tag on the same page changes nothing.
  if (tag instanceof HTMLScriptElement && !site.ameenChat) {
    const launcher = new Launcher(tag);
    site.ameenChat = Object.freeze({
      open: () => launcher.show(true),
      close: () => launcher.show(false),
      signIn: (token: TokenSource) => launcher.signIn(token),
      signOut: () => launcher.signIn(undefined),
    });
    if (document.body) launcher.add();
    else document.addEventListener('DOMContentLoaded', () => launcher.add());
  }
}
