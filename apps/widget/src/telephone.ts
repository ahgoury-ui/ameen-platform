/**
 * For a customer who has signed in and is on the telephone with the business: eight digits that
 * sign them in to that call. Whoever is told the digits is taken for the customer, so what they
 * are for, and that nobody else asks for them, is said before they are shown. They stand here and
 * not in the conversation, and are gone when they are no longer good.
 */
import { RequestFailed, type Client } from './client.js';
import { element } from './dom.js';
import type { Texts } from './texts.js';
import type { Opened } from './types.js';

export interface TelephoneOptions {
  readonly document: Document;
  readonly client: Pick<Client, 'callCode'>;
  readonly later: (ms: number, work: () => void) => () => void;
}

export class Telephone {
  readonly element: HTMLElement;
  readonly #options: TelephoneOptions;
  readonly #says: HTMLElement;
  readonly #digits: HTMLElement;
  readonly #open: HTMLButtonElement;
  readonly #show: HTMLButtonElement;
  #texts: Texts | undefined;
  #number: string | undefined;
  /** Rises with each beginning and end, so that digits that come late are not shown. */
  #round = 0;
  #cancel: () => void = () => undefined;

  constructor(options: TelephoneOptions) {
    this.#options = options;
    const { document } = options;
    this.#says = element(document, 'p', { attributes: { role: 'status', dir: 'auto' } });
    this.#digits = element(document, 'output', { className: 'digits', attributes: { dir: 'ltr' } });
    this.#open = element(document, 'button', { attributes: { type: 'button' }, onClick: () => (this.#show.getAttribute('data-shown') === 'true' || this.#digits.textContent !== '' ? this.quiet() : this.#ask()) });
    this.#show = element(document, 'button', { attributes: { type: 'button' }, onClick: () => void this.#get() });
    this.element = element(document, 'section', { className: 'telephone' }, [this.#open, this.#says, this.#digits, this.#show]);
    this.#draw('');
  }

  /** Belongs to one conversation. Without a number, or for somebody who has not signed in, nothing of it is there. */
  begin(talk: { readonly texts: Texts; readonly offer: Opened['telephone'] } | undefined): void {
    this.#texts = talk?.texts;
    this.#number = talk?.offer?.number;
    this.quiet();
  }

  /** Takes the digits away. */
  quiet(): void {
    this.#draw('');
  }

  #draw(says: string, { digits = '', shows = false } = {}): void {
    this.#round += 1;
    this.#cancel();
    this.#cancel = () => undefined;
    this.element.setAttribute('data-shown', String(this.#number !== undefined));
    this.#open.textContent = this.#texts?.onTelephone ?? '';
    this.#open.setAttribute('aria-expanded', String(says !== ''));
    this.#says.textContent = says;
    this.#digits.textContent = digits;
    this.#show.textContent = this.#texts?.showDigits ?? '';
    this.#show.setAttribute('data-shown', String(shows));
  }

  #ask(): void {
    // On both sides of a number in Arabic text its plus would change places.
    if (this.#texts && this.#number !== undefined) this.#draw(this.#texts.digitsWarning.replace('{number}', `\u2066+${this.#number}\u2069`), { shows: true });
  }

  async #get(): Promise<void> {
    const texts = this.#texts;
    if (!texts) return;
    this.#draw(`${texts.working}…`);
    const round = this.#round;
    try {
      const { digits, seconds } = await this.#options.client.callCode();
      if (round !== this.#round) return;
      this.#draw(texts.digitsHere, { digits: digits.replace(/^(\d{4})(\d{4})$/, '$1 $2') });
      this.#cancel = this.#options.later(seconds * 1000, () => this.#draw(texts.digitsOver));
    } catch (error) {
      if (round === this.#round) this.#draw((error instanceof RequestFailed && error.failure.message) || texts.failed);
    }
  }
}
