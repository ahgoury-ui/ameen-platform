/**
 * People who answer: where the customer's request for one stands, the way out of it, and what was
 * written to them since. What came is shown once, whichever way it came. While a request is open
 * the server is asked again when it says so; that question is what tells it what has arrived here.
 */
import { RequestFailed, type Client } from './client.js';
import { element } from './dom.js';
import type { Texts } from './texts.js';
import type { Action, Handoff, HandoffMessage } from './types.js';

/** The longest pause between two questions while the server gives no answer. */
const SLOWEST_MS = 60_000;
const NOTHING: Handoff = { state: 'none', messages: [] };

export interface PeopleOptions {
  readonly document: Document;
  readonly client: Pick<Client, 'messages'>;
  /** Does something after a time, and gives what takes it back. */
  readonly later: (ms: number, work: () => void) => () => void;
  /** Puts a line of theirs into the conversation. */
  readonly line: (parts: readonly HTMLElement[], className: string, whose: string) => void;
  readonly leave: (action: Action) => void;
}

export interface Conversation {
  readonly session: string;
  readonly locale: string;
  readonly texts: Texts;
}

export class People {
  readonly element: HTMLElement;
  readonly #options: PeopleOptions;
  readonly #standing: HTMLElement;
  readonly #signIn: HTMLElement;
  readonly #way: HTMLButtonElement;
  #talk: Conversation | undefined;
  #view = NOTHING;
  readonly #shown = new Set<string>();
  #last: string | undefined;
  /** Rises with everything that came, so that an answer to an older question changes nothing. */
  #round = 0;
  #cancel: () => void = () => undefined;

  constructor(options: PeopleOptions) {
    this.#options = options;
    const { document } = options;
    this.#standing = element(document, 'p', { attributes: { role: 'status', dir: 'auto' } });
    this.#signIn = element(document, 'p', { attributes: { dir: 'auto' } });
    this.#way = element(document, 'button', { attributes: { type: 'button' }, onClick: () => {
      const { leave } = this.#view;
      if (leave) this.#options.leave({ ...leave, kind: 'reply' });
    } });
    this.element = element(document, 'section', { className: 'people' }, [this.#standing, this.#signIn]);
    this.#draw();
  }

  /** Another conversation begins, or none: what belonged to the last one is forgotten. */
  begin(talk: Conversation | undefined): void {
    this.#talk = talk;
    this.#shown.clear();
    this.#last = undefined;
    this.take(NOTHING);
  }

  /** What came with an answer, or in reply to a question. Where the server did not know, what stood here still stands, and it is asked again. */
  take(view: Handoff): void {
    this.#round += 1;
    this.#cancel();
    this.#view = view.state === 'unknown' ? { ...this.#view, messages: [] } : view;
    for (const message of view.messages) if (!this.#shown.has(message.id)) this.#show(message);
    // Named by the next question also when it stood here before: the server gives again what nobody named.
    this.#last = view.messages.at(-1)?.id ?? this.#last;
    this.#draw();
    if (view.askAgainMs !== undefined) this.#wait(view.askAgainMs, view.askAgainMs);
  }

  /** The way out is not pressed twice, nor while something else is on its way. */
  set busy(busy: boolean) {
    this.#way.disabled = busy;
  }

  /** Asks now. A question that gets no answer is asked again, more and more slowly. One that is refused is not: the next message of the customer says why. */
  async ask(pause = SLOWEST_MS / 4): Promise<void> {
    if (!this.#talk) return;
    const { session, locale } = this.#talk;
    const round = (this.#round += 1);
    try {
      const view = await this.#options.client.messages(session, locale, this.#last);
      if (round === this.#round) this.take(view);
    } catch (error) {
      if (round !== this.#round || (error instanceof RequestFailed && !error.failure.retryable)) return;
      const next = Math.min(pause * 2, SLOWEST_MS);
      this.#wait(next, next);
    }
  }

  #wait(ms: number, pause: number): void {
    this.#cancel = this.#options.later(ms, () => void this.ask(pause));
  }

  #show({ id, from, name, text }: HandoffMessage): void {
    const { document, line } = this.#options;
    this.#shown.add(id);
    const words = text.split('\n').filter((one) => one.trim() !== '').map((one) => element(document, 'p', { text: one, attributes: { dir: 'auto' } }));
    const { person = '', notice = '' } = this.#talk?.texts ?? {};
    if (from === 'person') line([element(document, 'h3', { className: 'from', text: `${name} · ${person}`, attributes: { dir: 'auto' } }), ...words], 'theirs person', `${name}, ${person}`);
    else line(words, 'theirs platform', notice);
  }

  /** Only what changed is written, so that nobody hears the same twice and the button keeps the keyboard. */
  #draw(): void {
    const { state, queue = '', signIn = '', leave } = this.#view;
    const { waits = '', taken = '' } = this.#talk?.texts ?? {};
    const write = (part: HTMLElement, text: string): void => {
      if (part.textContent !== text) part.textContent = text;
    };
    write(this.#standing, state === 'none' ? '' : `${state === 'taken' ? taken : waits}: ${queue}`);
    write(this.#signIn, signIn);
    write(this.#way, leave?.label ?? '');
    const parts = [this.#standing, this.#signIn, ...(leave ? [this.#way] : [])];
    if (this.element.children.length !== parts.length) this.element.replaceChildren(...parts);
    this.element.setAttribute('data-state', state === 'none' && signIn === '' ? 'none' : state === 'none' ? 'ended' : state);
  }
}
