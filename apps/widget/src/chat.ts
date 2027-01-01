/** The conversation: what the customer wrote, what came back, and what they are asked. */
import { paintOf } from './brand.js';
import { buttonsOf, drawCard, remainingText, type CardTools } from './cards.js';
import { RequestFailed, type Client, type Heard, type Input } from './client.js';
import { element, link, webAddress } from './dom.js';
import { People } from './people.js';
import type { Sounds } from './sounds.js';
import { Telephone } from './telephone.js';
import { directionOf, placeOf, textsFor, type Texts } from './texts.js';
import type { Action, ConsentItem, Json, Opened, Reply } from './types.js';
import { Voice } from './voice.js';

export interface ChatOptions {
  readonly document: Document;
  readonly client: Client;
  /** Asks the page around the widget to hide it. */
  readonly onClose: () => void;
  /** The microphone and the loudspeaker, where the browser has them. */
  readonly sounds?: Sounds;
  /** Does something after a time, and gives what takes it back. Without it: the clock of the page. */
  readonly later?: (ms: number, work: () => void) => () => void;
  /** Gives what is filled with a color the one of the business. */
  readonly onPaint?: (paint: { readonly fill: string; readonly on: string }) => void;
}

/** The question a button answers, when it is a yes or a no. */
function questionOf(value: Json | undefined): string | undefined {
  const question = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as { question?: Json }).question : undefined;
  return typeof question === 'string' ? question : undefined;
}

export class Chat {
  readonly #options: ChatOptions;
  readonly #log: HTMLElement;
  readonly #notice: HTMLElement;
  readonly #working: HTMLElement;
  readonly #field: HTMLTextAreaElement;
  #suggested = false;
  readonly #send: HTMLButtonElement;
  readonly #title: HTMLElement;
  readonly #close: HTMLButtonElement;
  readonly #people: People;
  readonly #voice: Voice;
  readonly #telephone: Telephone;
  #texts: Texts = textsFor('en');
  #locale = 'en';
  /** The name of the assistant, when the business gave it one. */
  #name: string | undefined;
  #session: string | undefined;
  /** Rises with each new conversation, so that what still arrives for an old one is not shown. */
  #conversation = 0;
  #busy = 0;

  constructor(options: ChatOptions) {
    this.#options = options;
    const { document } = options;
    // The microphone is off at once, and not when the page around has answered.
    const close = (): void => {
      this.quiet();
      options.onClose();
    };
    this.#title = element(document, 'h2');
    this.#close = element(document, 'button', { className: 'close', text: '×', attributes: { type: 'button' }, onClick: close });
    this.#notice = element(document, 'p', { className: 'notice', attributes: { dir: 'auto' } });
    this.#log = element(document, 'main', { className: 'log', attributes: { role: 'log', 'aria-live': 'polite', tabindex: '0' } });
    this.#working = element(document, 'p', { className: 'working', attributes: { role: 'status' } });
    this.#field = element(document, 'textarea', { attributes: { rows: '2', maxlength: '4000', dir: 'auto' } });
    this.#send = element(document, 'button', { className: 'primary', attributes: { type: 'submit' } });
    const form = element(document, 'form', { className: 'write' }, [this.#field, this.#send]);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.#submit();
    });
    this.#field.addEventListener('keydown', (event) => {
      // Enter while a word is still being composed chooses the word.
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      this.#submit();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
    });
    const later = options.later ?? ((ms, work) => ((timer) => () => clearTimeout(timer))(setTimeout(work, ms)));
    this.#people = new People({
      document, client: options.client, leave: (action) => void this.#leave(action), later,
      line: (parts, className, whose) => {
        this.#line('theirs', parts, className, whose);
        if (className.split(' ').includes('person')) this.#voice.personWrote();
      },
    });
    this.#voice = new Voice({
      document, client: options.client, sounds: options.sounds, tools: () => this.#tools(), later, send: (text, heard) => void this.#say(text, heard),
      line: (parts, alarm) => {
        const line = this.#line('theirs', parts, 'theirs platform', this.#texts.notice);
        if (alarm) line.setAttribute('role', 'alert');
      },
    });
    this.#telephone = new Telephone({ document, client: options.client, later });
    document.body.append(element(document, 'header', {}, [this.#title, this.#close]), this.#notice, this.#log, this.#people.element, this.#working, this.#voice.element, this.#telephone.element, form);
    this.#speak('en');
  }

  /** Starts a conversation: at first, and again when somebody else signed in, because a session belongs to one customer. */
  async start(locale: string | undefined, question?: string): Promise<void> {
    const conversation = ++this.#conversation;
    this.#session = undefined;
    this.#people.begin(undefined);
    this.#voice.begin(undefined);
    this.#telephone.begin(undefined);
    this.#busy = 0;
    this.#log.replaceChildren();
    if (locale !== undefined) this.#speak(locale);
    // Once only, and never over what somebody is writing: a question that was sent or removed does not come back.
    if (question !== undefined && !this.#suggested && this.#field.value === '') this.#field.value = question;
    this.#suggested ||= question !== undefined;
    this.#work(1, this.#texts.opening);
    try {
      const opened = await this.#options.client.open(locale);
      if (conversation !== this.#conversation) return;
      this.#session = opened.sessionId;
      this.#name = opened.brand?.name;
      const paint = paintOf(opened.brand?.color);
      if (paint) this.#options.onPaint?.(paint);
      this.#speak(opened.locale);
      this.#notice.textContent = opened.disclosure.text;
      this.#people.begin({ session: opened.sessionId, locale: opened.locale, texts: this.#texts });
      this.#voice.begin({ session: opened.sessionId, locale: opened.locale, texts: this.#texts, offer: opened.voice });
      this.#telephone.begin({ texts: this.#texts, offer: opened.telephone });
      this.#work(-1);
      // Only somebody who is known can have a request from an earlier conversation.
      if (opened.people && opened.signedIn) void this.#people.ask();
      await this.#askConsent(opened, conversation);
    } catch (error) {
      if (conversation !== this.#conversation) return;
      this.#work(-1);
      this.#problem(error, () => void this.start(locale));
    }
  }

  /** Nobody sees it any more: the microphone is off, and nothing is said. */
  quiet(): void {
    this.#voice.quiet();
  }

  focus(): void {
    this.#field.focus();
  }

  #speak(locale: string): void {
    const { document } = this.#options;
    this.#locale = locale;
    this.#texts = textsFor(locale);
    document.documentElement.setAttribute('lang', locale);
    document.documentElement.setAttribute('dir', directionOf(locale));
    document.title = this.#name ?? this.#texts.title;
    this.#title.textContent = this.#name ?? this.#texts.title;
    this.#close.setAttribute('aria-label', this.#texts.close);
    this.#field.setAttribute('aria-label', this.#texts.messageLabel);
    this.#field.setAttribute('placeholder', this.#texts.messageLabel);
    this.#send.textContent = this.#texts.send;
  }

  #work(change: 1 | -1, text = this.#texts.working): void {
    this.#busy = Math.max(0, this.#busy + change);
    this.#working.textContent = this.#busy > 0 ? `${text}…` : '';
    this.#send.disabled = this.#busy > 0 || this.#session === undefined;
    this.#people.busy = this.#busy > 0;
    this.#voice.busy = this.#busy > 0;
  }

  #submit(): void {
    const text = this.#field.value.trim();
    if (text === '' || this.#send.disabled) return;
    this.#field.value = '';
    void this.#say(text);
  }

  #tools(): CardTools {
    return { document: this.#options.document, locale: this.#locale, texts: this.#texts, press: (action) => this.#press(action), leave: () => this.#log.focus({ preventScroll: true }), say: (text) => this.#say(text) };
  }

  #say(text: string, heard?: Heard): Promise<boolean> {
    this.#line('mine', [element(this.#options.document, 'p', { text, attributes: { dir: 'auto' } })]);
    return this.#turn({ kind: 'text', text, ...(heard ? { heard } : {}) });
  }

  #press(action: Action): Promise<boolean> {
    this.#line('mine', [element(this.#options.document, 'p', { text: action.label, attributes: { dir: 'auto' } })]);
    return this.#turn({ kind: 'ui_action', actionId: action.id, ...(action.value === undefined ? {} : { value: action.value }) }, action.kind);
  }

  /** The way out of a request for a person goes when it was taken: whoever pressed it writes on. */
  async #leave(action: Action): Promise<void> {
    await this.#press(action);
    this.focus();
  }

  /** One message from its first try to its answer. A yes or a no goes to where only those are taken. */
  async #turn(input: Input, kind?: Action['kind'], key = this.#options.client.newKey()): Promise<boolean> {
    const [session, conversation, { client }] = [this.#session, this.#conversation, this.#options];
    if (session === undefined) return false;
    const question = input.kind === 'ui_action' && (kind === 'confirm' || kind === 'cancel') ? questionOf(input.value) : undefined;
    const spoken = input.kind === 'text' && input.heard !== undefined;
    this.#work(1);
    if (spoken) this.#voice.waits();
    try {
      const reply = question === undefined
        ? await client.chat(session, this.#locale, key, input, () => undefined)
        : await client.confirm(session, this.#locale, key, { question, accepted: kind === 'confirm' });
      if (conversation === this.#conversation) this.#show(reply, () => void this.#turn(input, kind, key), spoken);
      return true;
    } catch (error) {
      // The same key again: if the first try did its work after all, this gets its answer.
      if (conversation === this.#conversation) {
        this.#voice.quiet();
        this.#problem(error, () => void this.#turn(input, kind, key), spoken);
      }
      return true;
    } finally {
      if (conversation === this.#conversation) this.#work(-1);
    }
  }

  #line(whose: 'mine' | 'theirs', parts: readonly HTMLElement[], className: string = whose, label = whose === 'mine' ? this.#texts.you : this.#texts.assistant): HTMLElement {
    const { document } = this.#options;
    const line = element(document, 'article', { className, attributes: { 'aria-label': label } }, parts);
    this.#log.append(line);
    line.scrollIntoView({ block: 'nearest' });
    return line;
  }

  /** `again` sends the same message once more, for an answer that says it could not be given yet. */
  #show(reply: Reply, again: () => void, spoken = false): void {
    const { document } = this.#options;
    const question = reply.ui.flatMap(({ actions }) => actions ?? []).find(({ kind }) => kind === 'confirm')?.value;
    this.#voice.answered({ turnId: reply.turnId, question: questionOf(question) }, spoken);
    // What people wrote was there before this answer. An answer that failed may not know of any.
    if (reply.handoff || !reply.error) this.#people.take(reply.handoff ?? { state: 'none', messages: [] });
    const tools = this.#tools();
    const drawn = reply.ui.map((payload) => ({ payload, card: drawCard(tools, payload, reply.text) }));
    const text = remainingText(reply.text, drawn.filter(({ card }) => card?.whole).map(({ payload }) => payload.fallbackText));
    const parts: HTMLElement[] = text.split('\n').filter((line) => line.trim() !== '').map((line): HTMLElement => element(document, 'p', { text: line, attributes: { dir: 'auto' } }));
    const asked = reply.ui.some(({ actions }) => actions?.some(({ kind }) => kind === 'confirm'));
    parts.push(...drawn.flatMap(({ card }) => (card ? [card.element] : [])));
    if (reply.confirmation && !asked) parts.push(...this.#confirmation(reply.confirmation));
    const sources = (reply.citations ?? []).flatMap(({ title: named, uri, place, pictureCertainty }) => {
      const title = named === undefined || named.trim() === '' ? undefined : `${named}${placeOf(this.#texts, place)}${pictureCertainty === undefined ? '' : ` (${this.#texts.pictured})`}`;
      const address = webAddress(uri);
      // A document that is no page of the web is named, and leads nowhere.
      if (address === undefined) return title === undefined ? [] : [element(document, 'li', { text: title, attributes: { dir: 'auto' } })];
      return [element(document, 'li', {}, [link(document, address, title ?? new URL(address).host, this.#texts.opensNew)])];
    });
    if (sources.length > 0) parts.push(element(document, 'section', { className: 'sources' }, [element(document, 'h3', { text: this.#texts.sources }), element(document, 'ul', {}, sources)]));
    if (reply.error?.retryable) parts.push(this.#againButton(this.#texts.again, again));
    // While a person answers, the assistant says nothing.
    if (parts.length > 0) this.#line('theirs', parts);
  }

  #againButton(label: string, again: () => void): HTMLElement {
    return buttonsOf({ ...this.#tools(), press: async () => (again(), true) }, [{ id: 'again', label, kind: 'reply' }]);
  }

  /** A confirmation whose card brought no buttons of its own is answered with its token. */
  #confirmation({ token, summary }: NonNullable<Reply['confirmation']>): HTMLElement[] {
    const answer = async (accepted: boolean): Promise<boolean> => {
      const { client } = this.#options;
      const [session, conversation, key] = [this.#session, this.#conversation, client.newKey()];
      if (session === undefined) return false;
      const ask = async (): Promise<void> => {
        this.#work(1);
        try {
          const reply = await client.confirm(session, this.#locale, key, { token, accepted });
          if (conversation === this.#conversation) this.#show(reply, () => void ask());
        } catch (error) {
          if (conversation === this.#conversation) this.#problem(error, () => void ask());
        } finally {
          if (conversation === this.#conversation) this.#work(-1);
        }
      };
      await ask();
      return true;
    };
    const tools: CardTools = { ...this.#tools(), press: ({ kind }) => answer(kind === 'confirm') };
    const actions: Action[] = [{ id: 'confirm', label: this.#texts.confirm, kind: 'confirm' }, { id: 'cancel', label: this.#texts.cancel, kind: 'cancel' }];
    const card = drawCard(tools, { ...summary, actions });
    return card ? [card.element] : [];
  }

  #problem(error: unknown, again: () => void, spoken = false): void {
    const { document } = this.#options;
    const failure = error instanceof RequestFailed ? error.failure : undefined;
    // The server does not have these words as something it heard, or not any more: only saying them again helps.
    const told = spoken && failure?.code === 'conflict' ? this.#texts.sayAgain : failure?.message;
    const parts: HTMLElement[] = [element(document, 'p', { text: told || this.#texts.failed, attributes: { dir: 'auto' } })];
    // A session that is over or is not this customer's cannot be asked again; a new one can.
    const over = failure?.code === 'not_found' || failure?.code === 'forbidden';
    if (over || (failure?.retryable ?? true)) {
      parts.push(over ? this.#againButton(this.#texts.anew, () => void this.start(this.#locale)) : this.#againButton(this.#texts.again, again));
    }
    this.#line('theirs', parts).setAttribute('role', 'alert');
  }

  async #askConsent({ signedIn, requiredConsent }: Opened, conversation: number): Promise<void> {
    if (!signedIn || requiredConsent.length === 0) return;
    const { client } = this.#options;
    const items = await client.consents(this.#locale);
    if (conversation !== this.#conversation) return;
    for (const item of items.filter(({ granted }) => !granted)) this.#line('theirs', this.#consentCard(item));
  }

  #consentCard(item: ConsentItem): HTMLElement[] {
    const { document, client } = this.#options;
    const press = async ({ kind }: Action): Promise<boolean> => {
      if (kind !== 'confirm') return true;
      try {
        await client.agree(this.#locale, item);
        this.#line('theirs', [element(document, 'p', { text: this.#texts.agreed })]);
        return true;
      } catch (error) {
        this.#line('theirs', [element(document, 'p', { text: (error instanceof RequestFailed && error.failure.message) || this.#texts.failed })]);
        return false;
      }
    };
    const actions: Action[] = [{ id: 'agree', label: this.#texts.agree, kind: 'confirm' }, { id: 'decline', label: this.#texts.decline, kind: 'cancel' }];
    return [element(document, 'p', { text: item.text, attributes: { dir: 'auto' } }), buttonsOf({ ...this.#tools(), press }, actions)];
  }
}
