/**
 * Speaking instead of writing. The microphone is on between two presses and at no other time, and
 * not before the customer agreed to what is said about it. What was understood stands in the
 * conversation like a written message, and every answer stands there too: nothing is only heard.
 * Which question had been spoken to its end is told with what was said next; whether that was a
 * yes is decided by the server.
 */
import { buttonsOf, type CardTools } from './cards.js';
import { RequestFailed, type Client, type Heard, type Say } from './client.js';
import { element } from './dom.js';
import type { Playing, Recording, Sounds } from './sounds.js';
import { textsFor, type Texts } from './texts.js';
import type { Opened } from './types.js';

export interface VoiceOptions {
  readonly document: Document;
  readonly client: Client;
  readonly sounds: Sounds | undefined;
  readonly tools: () => CardTools;
  /** Puts a line of the platform into the conversation. */
  readonly line: (parts: readonly HTMLElement[], alarm?: boolean) => void;
  /** Sends what was understood, as a message of the customer. */
  readonly send: (text: string, heard: Heard) => void;
  readonly later: (ms: number, work: () => void) => () => void;
}

/** What is known of an answer that may be spoken. */
export interface Spoken {
  readonly turnId: string | undefined;
  /** The yes-or-no question in it. */
  readonly question: string | undefined;
}
type State = 'none' | 'idle' | 'on' | 'hearing';
interface Talk {
  readonly session: string;
  readonly locale: string;
  readonly offer: NonNullable<Opened['voice']>;
}
/** After this long without an answer somebody who listens is told that it is worked on. */
const PATIENCE_MS = 3500;

export class Voice {
  readonly element: HTMLElement;
  readonly #options: VoiceOptions;
  readonly #talk: HTMLButtonElement;
  readonly #more: HTMLButtonElement;
  readonly #aloud: HTMLButtonElement;
  readonly #says: HTMLElement;
  #texts: Texts = textsFor('en');
  #open: Talk | undefined;
  #state: State = 'none';
  #agreed = false;
  #asked = false;
  /** Whether answers are spoken. The customer's to say. */
  #speaks = true;
  #busy = false;
  #recording: Recording | undefined;
  #playing: Playing | undefined;
  /** From the moment something is to be said until it was: also while its sound is on the way. */
  #talking = false;
  /** Rises with everything that ends what is being said, so that nothing late is played over it. */
  #turn = 0;
  #heardToEnd: string | undefined;
  #rest: { readonly turnId: string; readonly part: number } | undefined;
  #timer: (() => void) | undefined;
  /** Ends a recording that nobody ends. */
  #limit: (() => void) | undefined;
  /** Rises when the microphone is let go of, so that one that is given late is let go of too. */
  #press = 0;

  constructor(options: VoiceOptions) {
    this.#options = options;
    const { document } = options;
    this.#says = element(document, 'p', { attributes: { role: 'status' } });
    this.#talk = element(document, 'button', { className: 'talk', attributes: { type: 'button' }, onClick: () => void this.#pressed() });
    this.#more = element(document, 'button', { attributes: { type: 'button' }, onClick: () => void this.#goOn() });
    this.#aloud = element(document, 'button', { attributes: { type: 'button' }, onClick: () => {
      this.#speaks = !this.#speaks;
      if (!this.#speaks) this.#hush();
      this.#draw();
    } });
    this.element = element(document, 'section', { className: 'voice' }, [this.#says, this.#talk, this.#more, this.#aloud]);
    this.#draw();
  }

  /** Belongs to one conversation. Without one, or where nobody can speak, nothing of it is there. */
  begin(talk: { readonly session: string; readonly locale: string; readonly texts: Texts; readonly offer: Opened['voice'] } | undefined): void {
    this.quiet();
    this.#agreed = false;
    this.#asked = false;
    this.#open = talk?.offer && this.#options.sounds ? { session: talk.session, locale: talk.locale, offer: talk.offer } : undefined;
    if (talk) this.#texts = talk.texts;
    this.#state = this.#open ? 'idle' : 'none';
    this.#draw();
  }

  /** The microphone is off and nothing is said any more: at once, and whatever was going on. */
  quiet(): void {
    this.#hush();
    this.#press += 1;
    this.#limit?.();
    this.#recording?.drop();
    this.#recording = undefined;
    if (this.#state !== 'none') this.#state = 'idle';
    this.#draw();
  }

  /** While a message is worked on nothing new is said to it. The work goes on whatever happens here. */
  set busy(busy: boolean) {
    this.#busy = busy;
    this.#draw();
  }

  /** A message that was spoken is on its way. */
  waits(): void {
    const turn = this.#turn;
    this.#timer?.();
    this.#timer = this.#options.later(PATIENCE_MS, () => {
      if (turn === this.#turn) void this.#play([{ say: 'working' }], undefined);
    });
  }

  /** An answer has come. It is spoken when the message was; an earlier question is no longer the one that waits. */
  answered({ turnId, question }: Spoken, aloud: boolean): void {
    this.#hush();
    if (aloud && turnId !== undefined) void this.#play([{ turnId, part: 0 }], question);
  }

  /** A person wrote. That is said, and their words are read: they are not spoken in the voice of the assistant. */
  personWrote(): void {
    if (this.#agreed && !this.#talking && this.#state === 'idle') void this.#play([{ say: 'person' }], undefined);
  }

  #draw(): void {
    const texts = this.#texts;
    this.element.setAttribute('data-state', this.#state);
    this.#talk.textContent = this.#state === 'on' ? texts.endTalk : texts.talk;
    this.#talk.setAttribute('aria-pressed', String(this.#state === 'on'));
    this.#talk.disabled = this.#state === 'hearing' || (this.#busy && this.#state !== 'on');
    this.#more.textContent = texts.goOn;
    this.#more.setAttribute('data-shown', String(this.#rest !== undefined && !this.#talking && this.#state === 'idle'));
    this.#aloud.textContent = this.#speaks ? texts.quiet : texts.aloud;
    this.#aloud.setAttribute('data-shown', String(this.#agreed));
    this.#says.textContent = this.#state === 'on' ? texts.micOn : this.#state === 'hearing' ? `${texts.hearing}…` : this.#talking ? `${texts.speaking}…` : '';
  }

  /** Ends what is being said. A question that was cut off has not been heard. */
  #hush(): void {
    this.#turn += 1;
    this.#timer?.();
    this.#timer = undefined;
    this.#playing?.stop();
    this.#playing = undefined;
    this.#talking = false;
    this.#rest = undefined;
    this.#heardToEnd = undefined;
    this.#draw();
  }

  async #pressed(): Promise<void> {
    if (this.#state === 'on') return this.#finish();
    const { sounds } = this.#options;
    if (this.#state !== 'idle' || !sounds || this.#busy) return;
    if (!this.#agreed) return this.#ask();
    // What had been spoken to its end before the first word, and nothing that is cut off by it.
    const [after, rest, open, press] = [this.#heardToEnd, this.#rest, this.#open, (this.#press += 1)];
    this.#hush();
    [this.#heardToEnd, this.#rest] = [after, rest];
    this.#state = 'hearing';
    this.#draw();
    try {
      const recording = await sounds.record();
      if (press !== this.#press) return recording.drop();
      this.#recording = recording;
      this.#state = 'on';
      this.#limit = this.#options.later((open?.offer.seconds ?? 30) * 1000, () => void this.#finish());
    } catch {
      if (press !== this.#press) return;
      this.#state = 'idle';
      this.#tell(this.#texts.noMicrophone, true);
    }
    this.#draw();
  }

  async #finish(): Promise<void> {
    const [recording, open, after, press] = [this.#recording, this.#open, this.#heardToEnd, this.#press];
    if (!recording || !open) return;
    this.#limit?.();
    this.#recording = undefined;
    this.#state = 'hearing';
    this.#draw();
    try {
      const { text, certainty, proof = '', means } = await this.#options.client.listen(open.session, open.locale, recording.finish());
      // Whoever closed the chat meanwhile said nothing.
      if (press !== this.#press) return;
      this.#state = 'idle';
      if (text === '') this.#tell(this.#texts.nothingHeard);
      else if (means === 'go_on' && this.#rest) void this.#goOn();
      else this.#options.send(text, { proof, ...(certainty === undefined ? {} : { certainty }), ...(after === undefined ? {} : { after }) });
    } catch (error) {
      if (press === this.#press) this.#failed(error);
    }
    this.#draw();
  }

  /** Who answers and what happens to the sound, in writing and spoken, before anything is recorded. */
  #ask(): void {
    const { document, client, line, tools } = this.#options;
    const open = this.#open;
    if (!open || this.#asked) return;
    this.#asked = true;
    const buttons = buttonsOf({ ...tools(), press: async ({ kind }) => {
      this.#hush();
      this.#asked = false;
      if (kind !== 'confirm' || open !== this.#open) return true;
      try {
        await client.agreeToSpeak(open.session, open.offer.version);
        this.#agreed = true;
        this.#tell(this.#texts.canTalk);
        this.#draw();
        this.#talk.focus();
        return true;
      } catch (error) {
        this.#failed(error);
        return false;
      }
    } }, [{ id: 'agree', label: this.#texts.agree, kind: 'confirm' }, { id: 'decline', label: this.#texts.decline, kind: 'cancel' }]);
    line([element(document, 'p', { text: open.offer.notice, attributes: { dir: 'auto' } }), buttons]);
    void this.#play([{ say: 'notice' }], undefined);
  }

  async #goOn(): Promise<void> {
    const rest = this.#rest;
    // What is left stays there while somebody speaks.
    if (!rest || this.#state !== 'idle') return;
    this.#hush();
    await this.#play([rest], undefined);
  }

  /** One after the other, until the end or until something else begins. */
  async #play(wanted: Say[], question: string | undefined): Promise<void> {
    const { sounds, client } = this.#options;
    const open = this.#open;
    // Nothing is said into an open microphone.
    if (!open || !sounds || !this.#speaks || this.#state === 'on') return;
    const turn = this.#turn;
    const over = (): boolean => turn !== this.#turn;
    this.#talking = true;
    this.#draw();
    try {
      for (let what = wanted.shift(); what; what = wanted.shift()) {
        const { sound, part, parts, whole } = await client.speak(open.session, open.locale, what);
        if (over()) return;
        const playing = await sounds.play(sound);
        if (over()) return playing.stop();
        const next = 'turnId' in what && part + 1 < parts ? { turnId: what.turnId, part: part + 1 } : undefined;
        this.#playing = playing;
        this.#rest = whole ? undefined : next;
        await playing.ended;
        // What was cut off was cut off by something that began: a question in it was not heard to its end.
        if (over()) return;
        this.#playing = undefined;
        if (next && whole) wanted.push(next);
        if (!next) this.#heardToEnd = question;
      }
      this.#talking = false;
      this.#draw();
    } catch {
      if (over()) return;
      this.#playing = undefined;
      this.#talking = false;
      this.#draw();
      // The answer stands in the conversation, so this is no more than a word about it.
      if (this.#agreed) this.#says.textContent = this.#texts.notSpoken;
    }
  }

  #tell(text: string, alarm = false): void {
    this.#options.line([element(this.#options.document, 'p', { text, attributes: { dir: 'auto' } })], alarm);
  }

  /** One goes on in writing, in the same conversation. */
  #failed(error: unknown): void {
    const code = error instanceof RequestFailed ? error.failure.code : undefined;
    this.#state = 'idle';
    if (code === 'not_found') {
      this.quiet();
      this.#open = undefined;
      this.#state = 'none';
    }
    this.#tell(code === 'not_found' || code === 'rate_limited' ? this.#texts.noVoice : code === 'consent_missing' && error instanceof RequestFailed ? error.failure.message : this.#texts.notHeard, true);
    this.#draw();
  }
}
