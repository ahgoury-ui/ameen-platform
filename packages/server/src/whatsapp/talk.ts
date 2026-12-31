/**
 * What becomes of one message: an answer of the channel itself where there is no turn to make, and
 * otherwise a governed turn like any other. Nothing here reads what a customer means. What is
 * answered here is what a page of ours would do on the web: the notice, the consent, the sign-in.
 */
import type { AgentRuntime } from '@ameen/agent-runtime';
import { handoffText, readButtonId, textMessages, words, type OutMessage, type WhatsAppChannel } from '@ameen/channels';
import { ErrorCodes, tenantIdOf, type HandoffMessage, type Principal, type TenantScope, type TurnInput, type TurnResponse, type TurnRunnerPort } from '@ameen/kernel';
import type { Trust } from '@ameen/trust';
import { replyOf, type Answers, type Reply } from './answers.js';
import type { Item } from './inbox.js';
import { signedInNow, type KeptCard, type People, type Person, type Pressed } from './people.js';
import type { SentRecord } from './sender.js';
import { asksToSignOut, type Signing } from './signing.js';

/** For so long a message is tried whose turn could not be run. */
const PATIENCE_MS = 10 * 60_000;
/** Ten pictures at once get one answer. */
const ONLY_TEXT_MS = 30_000;

/** Nothing can be answered now: the message is looked at again, with this noted. */
export class NotNow extends Error {
  constructor(readonly failedTurn?: string) {
    super('whatsapp: the turn could not be run now');
  }
}
export interface TalkDeps {
  readonly runtime: TurnRunnerPort & Pick<AgentRuntime, 'messages'>;
  readonly channel: WhatsAppChannel;
  readonly consent: Pick<Trust['consent'], 'grant' | 'withdraw'>;
  readonly people: People;
  readonly signing: Signing;
  readonly answers: Answers;
  readonly sent: (scope: TenantScope, ref: string) => Promise<SentRecord | undefined>;
  /** What was held for a consent goes on. */
  readonly release: (scope: TenantScope, line: string) => Promise<void>;
  /** Makes the address of the page to sign in from a code. `undefined` where customers of the tenant cannot sign in with a browser. */
  readonly linkTo: (scope: TenantScope, person: Person) => Promise<((code: string) => string) | undefined>;
  readonly now: () => number;
}
export interface Outcome extends Reply {
  /** The turn that answered: what is agreed to later is compared with it. */
  readonly turn?: { readonly startedAt: number };
  /** What people wrote, which goes before the answer, each by itself. */
  readonly people?: readonly HandoffMessage[];
  /** The message waits for a consent. */
  readonly held?: true;
}

/** Who the turn is for: whoever signed in on the line, or the line. */
export function callerOf(scope: TenantScope, line: string, person: Person, now: number): Principal {
  const signedIn = signedInNow(person, now);
  const base = { kind: 'customer' as const, tenantId: tenantIdOf(scope), roles: [], scopes: [] };
  if (!signedIn) return { ...base, id: line, authLevel: 'identified', authenticatedAt: new Date(person.at).toISOString() };
  return { ...base, id: signedIn.customerId, authLevel: signedIn.level, ...(signedIn.labels ? { accessLabels: signedIn.labels } : {}), authenticatedAt: signedIn.since, expiresAt: new Date(signedIn.until).toISOString() };
}

const NOTHING: Outcome = { messages: [] };
const ARRIVED: readonly string[] = ['taken', 'sent', 'delivered', 'read'];

class Talk {
  readonly #deps: TalkDeps;

  constructor(deps: TalkDeps) {
    this.#deps = deps;
  }

  async #offer(scope: TenantScope, line: string, person: Person): Promise<readonly OutMessage[]> {
    const { linkTo, signing, answers } = this.#deps;
    const address = await linkTo(scope, person);
    const code = address && (await signing.offer(scope, line));
    return address && code !== undefined ? answers.signIn(person, address(code)) : [];
  }

  /** What became of the last answer: when the customer can have read it, and whether that is known. */
  async #lastAnswer(scope: TenantScope, { last }: Person): Promise<{ readonly known: boolean; readonly at: number; readonly ids: readonly string[] }> {
    const { sent } = this.#deps;
    const records = await Promise.all((last?.refs ?? []).map((ref) => sent(scope, ref)));
    return { known: records.every((record) => record !== undefined && ARRIVED.includes(record.state)), at: Math.max(0, ...records.map((record) => record?.at ?? 0)), ids: records.flatMap((record) => (record?.id === undefined ? [] : [record.id])) };
  }

  /**
   * When a typed message counts as written. A yes is one only to a question that was read before,
   * so a message counts as earlier than the question when it was written before the question had
   * left, when nobody knows whether the question arrived, and when it quotes another message.
   */
  #writtenAt({ last }: Person, { at, quotes }: Item, answer: { readonly known: boolean; readonly at: number; readonly ids: readonly string[] }): string {
    if (last === undefined) return new Date(at).toISOString();
    const reads = quotes === undefined ? answer.known && at >= answer.at : answer.ids.includes(quotes);
    // The provider's times have whole seconds. Whoever quotes the question wrote after it, whatever they say.
    return new Date(!reads ? Math.min(at, last.startedAt - 1) : quotes === undefined ? at : Math.max(at, answer.at)).toISOString();
  }

  async #turn(scope: TenantScope, line: string, person: Person, item: Item, input: TurnInput, before: readonly string[] = []): Promise<Outcome> {
    const { channel, runtime, now } = this.#deps;
    const caller = callerOf(scope, line, person, now());
    const answer = await this.#lastAnswer(scope, person);
    const request = await channel.toTurn(scope, { sessionId: person.sessionId, messageId: item.id, input, locale: person.locale, receivedAt: this.#writtenAt(person, item, answer), line }, caller);
    const { disclosure, ...whole } = await runtime.run(scope, request);
    // It can have been told before, with a sentence of the channel or a question for a consent.
    const response: TurnResponse = { ...whole, ...(disclosure && person.noticed !== true ? { disclosure } : {}) };
    // Nothing was done yet: another turn runs, or its server stopped. The same turn twice is its answer.
    if (response.status === 'failed' && response.error?.code === ErrorCodes.UNAVAILABLE && response.error.retryable && response.turnId !== item.failedTurn && now() - item.seen < PATIENCE_MS) throw new NotNow(response.turnId);
    const missing = answer.known ? [] : [words('mayBeMissing', person.locale)];
    const first = channel.fromResponse(scope, response, [...missing, ...before]);
    // The question that still waits was told in the message that may be missing: its values are said again, beside its buttons.
    const asked = questionOf(first.card) !== undefined && questionOf(first.card) === questionOf(person.card) ? person.card?.text : undefined;
    const shown = asked === undefined || answer.known ? first : channel.fromResponse(scope, response, [...missing, ...before, asked]);
    const said = replyOf(shown, person.card, response.status === 'with_person');
    const text = asked ?? first.messages.findLast(({ kind }) => kind === 'buttons' || kind === 'list')?.text;
    const reply = said.card && shown.card && text !== undefined ? { ...said, card: { ...said.card, text } } : said;
    const link = needsSignIn(response, caller) ? await this.#offer(scope, line, person) : [];
    return { ...reply, messages: [...reply.messages, ...link], turn: { startedAt: Date.parse(response.timings.startedAt) }, people: response.handoff?.messages ?? [] };
  }

  async #press(scope: TenantScope, line: string, person: Person, item: Item, buttonId: string): Promise<Outcome> {
    const { answers, people, consent, channel, release, now } = this.#deps;
    const pressed = readButtonId(buttonId);
    const { card } = person;
    const input: Pressed | undefined = pressed && card?.id === pressed.card && (card.usedBy === undefined || card.usedBy === item.id) ? card.inputs[pressed.index] : undefined;
    if (!input || !card) return answers.say(scope, person, words('oldButton', person.locale));
    // Used before it does anything: the same button does nothing a second time, whatever becomes of this one.
    await people.change(scope, line, (now_) => (now_.card?.id === card.id ? { ...now_, card: { ...card, usedBy: item.id } } : undefined));
    if (input.kind !== 'consent') return this.#turn(scope, line, person, item, input);
    const subjectId = callerOf(scope, line, person, now()).id;
    if (input.granted) await consent.grant(scope, { subjectId, purpose: input.purpose, version: input.version, locale: input.locale, channel: channel.kind });
    const next = input.granted ? await answers.consent(scope, { ...person, noticed: true }, subjectId) : undefined;
    if (next) return next;
    await people.change(scope, line, (now_) => ({ ...now_, asked: true }));
    await release(scope, line);
    return input.granted ? { messages: [], card: null } : { ...(await answers.say(scope, person, words('declined', person.locale))), card: null };
  }

  async #said(scope: TenantScope, line: string, person: Person, item: Item, input: TurnInput & { readonly kind: 'text' }): Promise<Outcome> {
    const { signing, answers, people, now } = this.#deps;
    const typed = await signing.type(scope, line, person, input.text, item.id);
    if (typed === 'wrong') return answers.say(scope, person, words('digitsWrong', person.locale));
    if (typed === 'over') return answers.say(scope, person, words('digitsOver', person.locale));
    if (typed) return this.#welcome(scope, line, person);
    if (person.signedIn && asksToSignOut(input)) {
      await signing.end(scope, line, 'asked');
      return { ...(await answers.say(scope, person, words('signedOut', person.locale))), card: null };
    }
    if (person.asked !== true) {
      const question = await answers.consent(scope, person, callerOf(scope, line, person, now()).id);
      if (question) return { ...question, held: true };
      await people.change(scope, line, (now_) => ({ ...now_, asked: true }));
    }
    return this.#turn(scope, line, person, item, input);
  }

  /** Whoever has just signed in is given what waited for that. */
  async #welcome(scope: TenantScope, line: string, person: Person): Promise<Outcome> {
    const { people, runtime, now } = this.#deps;
    const next = (await people.get(scope, line)) ?? person;
    const caller = callerOf(scope, line, next, now());
    const view = await runtime.messages(scope, { sessionId: next.sessionId, customer: { id: caller.id, authLevel: caller.authLevel }, locale: next.locale }).catch(() => undefined);
    return { messages: textMessages(words('signedIn', next.locale)), card: null, people: view?.messages ?? [] };
  }

  async answer(scope: TenantScope, line: string, person: Person, item: Item): Promise<Outcome> {
    const { signing, people, answers, now } = this.#deps;
    const { content } = item;
    switch (content.kind) {
      case 'mark':
        return NOTHING;
      case 'moved':
        await signing.end(scope, line, 'moved');
        return NOTHING;
      case 'unreadable':
      case 'too_long': {
        if (person.toldAt !== undefined && now() - person.toldAt < ONLY_TEXT_MS && content.kind === 'unreadable') return NOTHING;
        await people.change(scope, line, (now_) => ({ ...now_, toldAt: now() }));
        return answers.say(scope, person, words(content.kind === 'unreadable' ? 'onlyText' : 'tooLong', person.locale));
      }
      case 'press':
        return this.#press(scope, line, person, item, content.buttonId);
      case 'text':
        return this.#said(scope, line, person, item, content);
    }
  }
}

export function createTalk(deps: TalkDeps): (scope: TenantScope, line: string, person: Person, item: Item) => Promise<Outcome> {
  const talk = new Talk(deps);
  return (scope, line, person, item) => talk.answer(scope, line, person, item);
}

/** The question that the buttons of a card answer. */
function questionOf(card: Pick<KeptCard, 'inputs'> | undefined): string | undefined {
  for (const input of card?.inputs ?? []) {
    const value = input.kind === 'ui_action' ? (input.value as { readonly question?: unknown } | null | undefined) : undefined;
    if (typeof value?.question === 'string') return value.question;
  }
  return undefined;
}

/** Whether the answer was refused, or something is held back, only because nobody has signed in here. */
function needsSignIn(response: TurnResponse, caller: Principal): boolean {
  if (caller.authLevel !== 'identified') return false;
  return response.status === 'needs_step_up' || response.error?.code === ErrorCodes.UNAUTHENTICATED || response.handoff?.signIn !== undefined;
}

/** The words of a person as messages. */
export const personMessages = (message: HandoffMessage): OutMessage[] => textMessages(handoffText(message));
