/**
 * What becomes of one message: an answer of the channel itself where there is no turn to make, and
 * otherwise a governed turn like any other. Nothing here reads what a customer means. What is
 * answered here is what a page of ours would do on the web: the notice, the consent, the sign-in.
 */
import type { AgentRuntime } from '@ameen/agent-runtime';
import { consentIn, handoffText, readButtonId, textMessages, words, type OutMessage, type WhatsAppChannel } from '@ameen/channels';
import { ErrorCodes, tenantIdOf, type HandoffMessage, type Principal, type TenantScope, type TurnInput, type TurnResponse, type TurnRunnerPort } from '@ameen/kernel';
import type { Trust } from '@ameen/trust';
import { replyOf, type Answers, type Reply } from './answers.js';
import type { Item, MadeFor, Then } from './inbox.js';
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
  readonly consent: Pick<Trust['consent'], 'grant' | 'check' | 'activeVersion'>;
  readonly people: People;
  readonly signing: Signing;
  readonly answers: Answers;
  readonly sent: (scope: TenantScope, ref: string) => Promise<SentRecord | undefined>;
  /** What was held for a consent goes on. */
  readonly release: (scope: TenantScope, line: string) => Promise<void>;
  /** What waited for this customer to sign in goes out. */
  readonly give: (scope: TenantScope, line: string, to: MadeFor) => Promise<void>;
  /** The way to sign in. Nothing where customers of the tenant cannot sign in with a browser. */
  readonly offer: (scope: TenantScope, line: string, person: Person, why?: string) => Promise<readonly OutMessage[]>;
  readonly digestOf: (scope: TenantScope, customerId: string) => string;
  readonly now: () => number;
}
/** What is said, and what the message makes of the conversation once that is written down. */
export interface Outcome extends Reply, Pick<Then, 'asked' | 'reminded' | 'toldAt' | 'wrong' | 'leaves'> {
  /** When the turn that answers began, or a question was asked: what is agreed to later is compared with it. `null`: what was said before counts for nothing any more. */
  readonly startedAt?: number | null;
  /** Whose sign-in it was made for. It is told to nobody else. */
  readonly madeFor?: MadeFor;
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

  #madeFor(scope: TenantScope, person: Person): Pick<Outcome, 'madeFor'> {
    const signedIn = signedInNow(person, this.#deps.now());
    return signedIn ? { madeFor: { session: person.sessionId, whose: this.#deps.digestOf(scope, signedIn.customerId) } } : {};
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
  #writtenAt({ last }: Person, item: Item, answer: { readonly known: boolean; readonly at: number; readonly ids: readonly string[] }): string {
    const { at, quotes } = item;
    if (last === undefined) return new Date(at).toISOString();
    // The provider's times have whole seconds. Whoever quotes the question wrote after it, whatever they say.
    return new Date(!hasRead(item, answer) ? Math.min(at, last.startedAt - 1) : quotes === undefined ? at : Math.max(at, answer.at)).toISOString();
  }

  async #turn(scope: TenantScope, line: string, person: Person, item: Item, input: TurnInput, pressed = false): Promise<Outcome> {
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
    const first = channel.fromResponse(scope, response, missing);
    // The question that still waits was told in the message that may be missing: its values are said again, beside its buttons.
    const asked = questionOf(first.card) !== undefined && questionOf(first.card) === questionOf(person.card) ? person.card?.text : undefined;
    const shown = asked === undefined || answer.known ? first : channel.fromResponse(scope, response, [...missing, asked]);
    const said = replyOf(shown, pressed ? undefined : person.card, response.status === 'with_person');
    const text = asked ?? first.messages.findLast(({ kind }) => kind === 'buttons' || kind === 'list')?.text;
    const reply = said.card && shown.card && text !== undefined ? { ...said, card: { ...said.card, text } } : said;
    const link = needsSignIn(response, caller) ? await this.#deps.offer(scope, line, person) : [];
    return { ...reply, messages: [...reply.messages, ...link], startedAt: Date.parse(response.timings.startedAt), people: response.handoff?.messages ?? [], ...this.#madeFor(scope, person) };
  }

  async #press(scope: TenantScope, line: string, person: Person, item: Item, buttonId: string): Promise<Outcome> {
    const pressed = readButtonId(buttonId);
    const { card } = person;
    // The card is there until the answer to this press is written, and then no more: the same button does nothing a second time.
    const input: Pressed | undefined = pressed && card?.id === pressed.card ? card.inputs[pressed.index] : undefined;
    if (!input) return this.#deps.answers.say(scope, person, words('oldButton', person.locale));
    return input.kind === 'consent' ? this.#agreed(scope, line, person, input) : this.#turn(scope, line, person, item, input, true);
  }

  /** What becomes of an answer to the question for a consent. What waited goes on, also after a no: the turn refuses what needs the consent. */
  async #agreed(scope: TenantScope, line: string, person: Person, { purpose, version, locale, granted }: Pressed & { readonly kind: 'consent' }): Promise<Outcome> {
    const { answers, consent, channel, release, now } = this.#deps;
    const subjectId = callerOf(scope, line, person, now()).id;
    // Only the text in force can be agreed to. When another took its place, that one is asked for.
    if (granted && (await consent.activeVersion(scope, purpose))?.version === version && !(await consent.check(scope, { subjectId, purpose })).granted) await consent.grant(scope, { subjectId, purpose, version, locale, channel: channel.kind });
    const next = granted ? await answers.consent(scope, { ...person, noticed: true }, subjectId) : undefined;
    if (next) return { ...next, startedAt: now() };
    await release(scope, line);
    return { ...(granted ? { messages: [] } : await answers.say(scope, person, words('declined', person.locale))), card: null, startedAt: null, asked: true };
  }

  /** A message while a consent is missing. It is asked for once; what is written before the answer waits. `undefined`: none is missing. */
  async #first(scope: TenantScope, line: string, person: Person, item: Item, text: string): Promise<Outcome | undefined> {
    const { answers, release, now } = this.#deps;
    const { card } = person;
    const choice = consentIn(text);
    const open = card?.inputs.every(({ kind }) => kind === 'consent') ? await this.#lastAnswer(scope, person) : undefined;
    if (card && open) {
      const input = card.inputs[choice === 'agree' ? 0 : 1];
      if (choice !== undefined && input?.kind === 'consent' && hasRead(item, open)) return this.#agreed(scope, line, person, input);
      if (open.known) return { ...(person.reminded ? { messages: [] } : await answers.say(scope, person, words('consentWaits', person.locale))), held: true, reminded: true };
    }
    const question = await answers.consent(scope, person, callerOf(scope, line, person, now()).id);
    if (question) return { ...question, held: true, startedAt: now() };
    // Agreed to elsewhere, or by whoever signed in since: nothing waits any more.
    await release(scope, line);
    return undefined;
  }

  async #said(scope: TenantScope, line: string, person: Person, item: Item, input: TurnInput & { readonly kind: 'text' }): Promise<Outcome> {
    const { signing, answers, people } = this.#deps;
    const typed = await signing.type(scope, line, person, input.text, item);
    if (typed === 'late') return answers.say(scope, person, words('digitsLate', person.locale));
    if (typed && 'wrong' in typed) return { ...(await answers.say(scope, person, words(typed.wrong.tries === undefined ? 'digitsOver' : 'digitsWrong', person.locale))), wrong: typed.wrong };
    if (typed) return this.#welcome(scope, line, person);
    if (person.signedIn && asksToSignOut(input)) return { ...(await answers.say(scope, person, words('signedOut', person.locale))), card: null, leaves: people.newSession() };
    if (person.asked === true) return this.#turn(scope, line, person, item, input);
    return (await this.#first(scope, line, person, item, input.text)) ?? { ...(await this.#turn(scope, line, person, item, input)), asked: true };
  }

  /** Whoever has just signed in is given what waited for that. */
  async #welcome(scope: TenantScope, line: string, person: Person): Promise<Outcome> {
    const { people, runtime, give, now } = this.#deps;
    const next = (await people.get(scope, line)) ?? person;
    const caller = callerOf(scope, line, next, now());
    const made = this.#madeFor(scope, next);
    if (made.madeFor) await give(scope, line, made.madeFor);
    const view = await runtime.messages(scope, { sessionId: next.sessionId, customer: { id: caller.id, authLevel: caller.authLevel }, locale: next.locale }).catch(() => undefined);
    return { messages: textMessages(words('signedIn', next.locale)), card: null, people: view?.messages ?? [], ...made };
  }

  async answer(scope: TenantScope, line: string, person: Person, item: Item): Promise<Outcome> {
    const { signing, offer, answers, now } = this.#deps;
    const { content } = item;
    // Begun with while somebody was signed in, whose hour is over since. What it did is theirs to know, and whoever writes now is not taken for them.
    if (item.session !== undefined && item.session !== person.sessionId && item.digits !== true && (content.kind === 'press' || content.kind === 'text')) {
      const [why, ways] = [words('endedMeanwhile', person.locale), await offer(scope, line, person, words('endedMeanwhile', person.locale))];
      return ways.length > 0 ? { messages: ways, card: null } : { ...(await answers.say(scope, person, why)), card: null };
    }
    switch (content.kind) {
      case 'mark':
        return NOTHING;
      case 'moved':
        await signing.end(scope, line, 'moved');
        return NOTHING;
      case 'unreadable':
      case 'too_long': {
        if (person.toldAt !== undefined && now() - person.toldAt < ONLY_TEXT_MS && content.kind === 'unreadable') return NOTHING;
        return { ...(await answers.say(scope, person, words(content.kind === 'unreadable' ? 'onlyText' : 'tooLong', person.locale))), toldAt: now() };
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

/** Whether what was typed was written after the question was read: by the time of both, or because it quotes it. */
function hasRead({ at, quotes }: Item, question: { readonly known: boolean; readonly at: number; readonly ids: readonly string[] }): boolean {
  return quotes === undefined ? question.known && at >= question.at : question.ids.includes(quotes);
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
