/**
 * What becomes of one step of a call: a sentence of the channel itself where there is no turn to
 * make, and otherwise a governed turn like any other. Nothing here reads what a caller means: a
 * key is a press, words go to the engine with how sure they are. What is answered here is what a
 * page of ours would do on the web. Decision 0126.
 */
import type { AgentRuntime } from '@ameen/agent-runtime';
import { MOST_AT_ONCE, callTurn, callWords, choicesOf, saysGoOn, spokenLine, spokenOf, splitText, voiceWords, type CallWordsId, type Caught, type ScriptItem } from '@ameen/channels';
import { ErrorCodes, tenantIdOf, type HandoffMessage, type HandoffView, type Principal, type TenantScope, type TurnInput, type TurnResponse, type TurnRunnerPort } from '@ameen/kernel';
import { CODE_DIGITS, TRIES_IN_A_CALL, type Codes } from './codes.js';
import { MOST_SIGNING, awaitsDigits, type Call, type CallerIn, type Patch, type Question, type Records } from './record.js';

/** So many steps in a row without a word end a call where nobody waits for a person. */
const MOST_SILENT = 3;
/** Whoever looks for the digits on another screen is told in every so many steps that there is time. */
const SAYS_TAKE_TIME = 3;
/** Whoever waits for a person is told in every so many steps that nobody has written yet. */
const SAYS_IT_WAITS = 4;
/** So often the notice is said before a call without an agreement ends. */
const NOTICE_TWICE = 2;

/** The turn could not be run now, and nothing was done: the step is looked at again, with this noted. */
export class NotYet extends Error {
  constructor(readonly failedTurn: string) {
    super('telephone: the turn could not be run now');
  }
}
export interface Outcome {
  readonly say: readonly ScriptItem[];
  readonly ends?: true;
  readonly patch?: Patch;
  /** Somebody signed in by this step. It holds when no erasure of theirs began since the stamp. */
  readonly enters?: { readonly who: CallerIn; readonly key: string; readonly stamp: string };
  /** Digits that were none of the site's. They count when the step is taken. */
  readonly missed?: true;
}
export interface TalkDeps {
  readonly runtime: TurnRunnerPort & Pick<AgentRuntime, 'messages'>;
  readonly codes: Pick<Codes, 'redeem'>;
  readonly records: Pick<Records, 'newSession'>;
  /** Somebody the platform does not know, where the tenant talks to such people. */
  readonly stranger: (scope: TenantScope) => Promise<Principal | undefined>;
  /** The languages of the first words, in the order of their keys, with what the tenant tells about whom they talk to. */
  readonly notices: (scope: TenantScope) => Promise<readonly { readonly locale: string; readonly text: string }[]>;
  /** The currencies its packs count in: beside them a number is a sum, however it is written. */
  readonly currenciesOf: (scope: TenantScope) => Promise<ReadonlySet<string>>;
  /** Whether the minutes that the plan of the tenant includes are used up. */
  readonly usedUp: (scope: TenantScope) => Promise<boolean>;
  /** Writes down that somebody agreed, before anything is listened to. */
  readonly onAgreed: (scope: TenantScope, key: string, locale: string) => Promise<void>;
}
export interface StepOf {
  readonly key: string;
  readonly call: Call;
  readonly caught: Caught;
  readonly at: number;
  readonly failedTurn?: string;
  /** Of whoever has signed in, given before the record was read. */
  readonly stamp?: string;
}

const sayItem = (text: string, locale: string, whole = false): ScriptItem => ({ kind: 'say', text, locale, ...(whole ? { whole: true } : {}) });
/** What others wrote, in as many parts as it takes: the line says no more than so much at once, and leaves nothing out. */
const sayAll = (text: string, locale: string, whole = false): ScriptItem[] => splitText(text, MOST_AT_ONCE).map((part) => sayItem(part, locale, whole));
export const sentence = (id: CallWordsId, locale: string, whole = false): ScriptItem => sayItem(callWords(id, locale), locale, whole);

/** Whoever signed in for this call, as the engine knows them: with their labels, and without a token. */
export function principalOf(scope: TenantScope, { customerId, level, labels, since, until }: CallerIn): Principal {
  return { kind: 'customer', tenantId: tenantIdOf(scope), id: customerId, roles: [], scopes: [], authLevel: level, ...(labels ? { accessLabels: labels } : {}), authenticatedAt: since, expiresAt: new Date(until).toISOString() };
}

/** The yes and the no of an answer that asks for one, and by which name a spoken yes has to call it. */
function questionIn(response: TurnResponse): Question | undefined {
  const choices = choicesOf(response.ui, response.confirmation, response.locale);
  const [yes, no] = [true, false].map((wanted) => choices.find(({ input }) => (input.kind === 'confirmation' ? input.accepted === wanted : input.kind === 'ui_action' && input.actionId === (wanted ? 'confirm' : 'cancel')))?.input);
  if (!yes || !no) return undefined;
  const value = yes.kind === 'ui_action' ? (yes.value as { readonly question?: unknown } | null | undefined) : undefined;
  return { ...(typeof value?.question === 'string' ? { id: value.question } : {}), yes, no };
}

/** Whether the answer was refused, or something is held back, only because of how the caller is known. */
const needsSignIn = ({ status, error, handoff }: TurnResponse): boolean => status === 'needs_step_up' || error?.code === ErrorCodes.UNAUTHENTICATED || handoff?.signIn !== undefined;
/**
 * Whether it leaves whoever looks for the digits where they are: it is about signing in, or it
 * rests on nothing, as when "wait, where is it" was not understood. Any other answer shows that
 * they went on without them.
 */
const stillLooking = (response: TurnResponse): boolean => needsSignIn(response) || response.status === 'failed' || (response.status === 'answered' && response.citations.length === 0 && response.receiptIds.length === 0);
/** Nothing was done: another turn runs, its server stopped, or the store did not take the message in. Nobody has to say it again for that. */
const notRun = ({ status, error }: TurnResponse): boolean => status === 'failed' && ((error?.code === ErrorCodes.UNAVAILABLE && error.retryable) || error?.code === ErrorCodes.INTERNAL);

export class Talk {
  readonly #deps: TalkDeps;

  constructor(deps: TalkDeps) {
    this.#deps = deps;
  }

  /** The first words, each in its own language, and each to its end: nobody agrees to what they did not hear. */
  async firstWords(scope: TenantScope): Promise<readonly ScriptItem[]> {
    const notices = await this.#deps.notices(scope);
    return notices.flatMap(({ locale, text }, index) => [
      ...text.split('\n').map((line) => spokenLine(line, locale, 'linkCall')).flatMap((line) => sayAll(line, locale, true)),
      sentence('notice', locale, true), sayItem(callWords('agree', locale, { key: String(index + 1) }), locale, true),
    ]);
  }

  async #notice(scope: TenantScope, { key, call, caught }: StepOf): Promise<Outcome> {
    const chosen = caught.kind === 'keys' ? (await this.#deps.notices(scope))[Number(caught.keys) - 1] : undefined;
    if (chosen) {
      await this.#deps.onAgreed(scope, key, chosen.locale);
      const say = [sentence((await this.#deps.usedUp(scope)) ? 'onlyPerson' : 'welcome', chosen.locale)];
      return { say, patch: { agreed: true, locale: chosen.locale, said: say } };
    }
    if (call.asked >= NOTICE_TWICE) return { say: (await this.#deps.notices(scope)).map(({ locale }) => sentence('notAgreed', locale)), ends: true };
    return { say: call.said, patch: { asked: call.asked + 1 } };
  }

  /** What people wrote, in their name, and once in a request what a caller can count on. */
  #told(call: Call, handoff: Pick<HandoffView, 'state' | 'messages' | 'leave'> | undefined, own: ReadonlySet<string>): { readonly say: ScriptItem[]; readonly standing: ScriptItem[]; readonly patch: Patch } {
    const { locale } = call;
    const spoken = (text: string): ScriptItem[] => text.split('\n').map((line) => spokenLine(line, locale, 'linkCall', own)).flatMap((line) => sayAll(line, locale));
    const messages: readonly HandoffMessage[] = handoff?.messages ?? [];
    const say = messages.flatMap(({ from, text }) => [...(from === 'person' ? [sentence('staffWrites', locale)] : []), ...spoken(text)]);
    const waits = handoff?.state === 'waiting' || handoff?.state === 'taken' || (handoff?.state === 'unknown' && call.person === true);
    const last = messages.at(-1)?.id;
    return {
      say, standing: waits && call.person !== true ? [sentence(call.signedIn ? 'personSite' : 'personHere', locale)] : [],
      ...{ patch: { ...(handoff ? { person: waits ? true : undefined, leave: waits ? (handoff.leave?.id ?? call.leave) : undefined } : {}), ...(last === undefined ? {} : { after: last }) } },
    };
  }

  async #caller(scope: TenantScope, { signedIn }: Call): Promise<Principal | undefined> {
    return signedIn ? principalOf(scope, signedIn) : this.#deps.stranger(scope);
  }

  /** Runs the turn of this step. One that could not run is not its answer yet. */
  async #run(scope: TenantScope, { key, call, at, failedTurn, stamp }: StepOf, input: TurnInput, caller: Principal): Promise<TurnResponse> {
    const { locale, sessionId, step } = call;
    const request = callTurn(scope, { sessionId, call: key, step, input, locale, receivedAt: new Date(at).toISOString() }, caller);
    // Whom they talk to was said at the beginning.
    const { disclosure: _told, ...response } = await this.#deps.runtime.run(scope, stamp === undefined ? request : { ...request, erasureStamp: stamp });
    if (notRun(response) && response.turnId !== failedTurn) throw new NotYet(response.turnId);
    return response;
  }

  async #turn(scope: TenantScope, step: StepOf, input: TurnInput): Promise<Outcome> {
    const { call } = step;
    const { locale } = call;
    const caller = await this.#caller(scope, call);
    // This tenant talks to nobody it does not know: that is said, and how to change it.
    if (!caller) return this.#howToSignIn(call);
    const response = await this.#run(scope, step, input, caller);
    // Nothing new is taken, nothing is open in this call, and its own minutes are over: it ends. Where only the turns are, the line can still ask for a person.
    if (response.error?.code === ErrorCodes.BUDGET_EXHAUSTED && !call.question && !call.value && !call.person && (await this.#deps.usedUp(scope))) return { say: [sentence('usedUp', locale)], ends: true };
    const own = await this.#deps.currenciesOf(scope);
    const { parts, whole } = spokenOf(response, 'telephone', own);
    const question = questionIn(response);
    const { say: people, standing, patch } = this.#told(call, response.handoff, own);
    const rest = whole ? [] : parts.slice(1);
    const answer = (whole ? parts : parts.slice(0, 1)).map((text) => sayItem(text, response.locale, whole));
    const say = [
      ...people, ...answer, ...(rest.length > 0 ? [sayItem(voiceWords('goOn', locale), locale)] : []), ...standing,
      ...(needsSignIn(response) ? [sentence(call.signedIn ? 'signInMore' : 'signInOffer', locale)] : []), ...(question ? [sentence('yesNo', locale, true)] : []),
    ];
    // Before a question nothing can be interrupted either: that would jump over it.
    const said = question || whole ? say.map((item) => ({ ...item, whole: true }) as ScriptItem) : say;
    const value = response.status === 'needs_input' && !question ? true : undefined;
    return { say: said, patch: { ...patch, said, silent: 0, ...(question || value || !stillLooking(response) ? { signing: undefined } : {}), question, value, rest: rest.length > 0 ? rest : undefined } };
  }

  /** A sentence of ours. A question that is open stays open, and is said again after it. */
  #still({ question, said }: Call, say: readonly ScriptItem[], patch: Patch = {}): Outcome {
    return { say: [...say, ...(question ? said : [])], patch: { silent: 0, said: question ? said : say, ...patch } };
  }

  /** How to sign in. It takes a while, and another conversation begins with it: nothing stays asked. */
  #howToSignIn({ locale, question, step }: Call): Outcome {
    const say = [...(question ? [sentence('notDone', locale)] : []), sentence('howToSignIn', locale)];
    return { say, patch: { silent: 0, said: say, question: undefined, value: undefined, rest: undefined, signing: step } };
  }

  /** Nobody said anything. Whoever waits for a person is read what one wrote. */
  async #silence(scope: TenantScope, { call }: StepOf): Promise<Outcome> {
    const { locale, silent, question, said } = call;
    const count = silent + 1;
    const caller = call.person ? await this.#caller(scope, call) : undefined;
    if (caller) {
      const { id, authLevel } = caller;
      const view = await this.#deps.runtime.messages(scope, { sessionId: call.sessionId, customer: authLevel === 'anonymous' ? { authLevel } : { id, authLevel }, locale, ...(call.after === undefined ? {} : { after: call.after }) });
      const { say, patch } = this.#told(call, view, await this.#deps.currenciesOf(scope));
      if (say.length > 0) return { say, patch: { ...patch, silent: 0, ...(question ? {} : { said: say }) } };
      if (patch.person) return { say: count % SAYS_IT_WAITS === 0 ? [sentence('staffWaits', locale)] : [], patch: { ...patch, silent: count } };
    }
    if (awaitsDigits(call) && count < MOST_SIGNING) return { say: count % SAYS_TAKE_TIME === 0 ? [sentence('takeTime', locale)] : [], patch: { silent: count } };
    if (count >= MOST_SILENT) return { say: [sentence(question ? 'goodbyeOpen' : 'goodbye', locale)], ends: true };
    // A question is said again. A long answer is not: whoever wants it presses the star.
    return { say: [sentence(count > 1 ? 'stillThere' : 'silent', locale), ...(question ? said : [])], patch: { silent: count } };
  }

  /**
   * The conversation of somebody unknown ends where they sign in, and what waited in it for a
   * person with it: it is no request of whoever they are now, and nobody would hear the answer.
   * What a person wrote until then is still read out.
   */
  async #left(scope: TenantScope, step: StepOf): Promise<ScriptItem[]> {
    const { call } = step;
    const { locale } = call;
    const caller = call.person && call.leave !== undefined ? await this.#caller(scope, call) : undefined;
    if (!call.person) return [];
    if (!caller || call.leave === undefined) return [sentence('personLost', locale)];
    // What was read out before counts as fetched, and is not said again.
    if (call.after !== undefined) await this.#deps.runtime.messages(scope, { sessionId: call.sessionId, customer: { authLevel: 'anonymous' }, locale, after: call.after });
    const response = await this.#run(scope, step, { kind: 'ui_action', actionId: call.leave }, caller);
    const { say } = this.#told(call, response.handoff, await this.#deps.currenciesOf(scope));
    return [...say, sentence(response.status === 'answered' ? 'personClosed' : 'personLost', locale)];
  }

  /** The digits that the site shows to whoever has signed in there. */
  async #digits(scope: TenantScope, stepOf: StepOf, digits: string): Promise<Outcome> {
    const { key, call } = stepOf;
    const { locale, tries, step } = call;
    if (tries >= TRIES_IN_A_CALL) return this.#still(call, [sentence('codeOver', locale)]);
    const found = await this.#deps.codes.redeem(scope, digits, { call: key, step });
    if (found.how === 'over') return this.#still(call, [sentence('codeOver', locale)]);
    if (found.how === 'consent') return this.#still(call, [sentence('consentMissing', locale)]);
    if (found.how !== 'in') return { ...this.#still(call, [sentence(tries + 1 >= TRIES_IN_A_CALL ? 'codeOver' : 'codeWrong', locale)], { tries: tries + 1 }), missed: true };
    const before = await this.#left(scope, stepOf);
    const say = [...before.slice(0, -1), sentence('signedIn', locale), ...before.slice(-1)];
    // Another person, so another conversation: nothing of what was asked before is theirs.
    return { say, enters: found, patch: { said: say, silent: 0, signedIn: found.who, signing: undefined, sessionId: this.#deps.records.newSession(), question: undefined, value: undefined, rest: undefined, person: undefined, leave: undefined, after: undefined } };
  }

  async #keys(scope: TenantScope, step: StepOf, pressed: string): Promise<Outcome> {
    const { call } = step;
    const { locale, question, value, signedIn, said } = call;
    if (pressed === '*') return { say: said, patch: { silent: 0 } };
    const keys = pressed.replace(/[*#]/g, '');
    if (keys === '') return this.#lost(call);
    if (question && (keys === '1' || keys === '2')) return this.#turn(scope, step, keys === '1' ? question.yes : question.no);
    if (keys === '0') return this.#turn(scope, step, { kind: 'text', text: callWords('askPerson', locale) });
    if (!value && keys === '9') return signedIn ? this.#still(call, [sentence('alreadyIn', locale)]) : this.#howToSignIn(call);
    // Digits are a try to sign in only from whoever chose to. Those that nobody asked for may be an order number, or the digits all the same: they count against nobody, and are not kept as a message.
    if (!value && !signedIn && awaitsDigits(call)) return keys.length === CODE_DIGITS ? this.#digits(scope, step, keys) : this.#still(call, [sentence('codePart', locale)]);
    if (!value && !signedIn && keys.length === CODE_DIGITS) return this.#still(call, [sentence('codeFirst', locale)]);
    // Keys are certain: what they are is not read back as something that was heard.
    return this.#turn(scope, step, { kind: 'text', text: keys });
  }

  #lost(call: Call): Outcome {
    return this.#still(call, [sentence('lost', call.locale)]);
  }

  /** What is left of a long answer, without a turn: it was given with the first part of it. */
  #goOn(call: Call, [next = '', ...rest]: readonly string[]): Outcome {
    const { locale } = call;
    const say = [sayItem(next, locale), ...(rest.length > 0 ? [sayItem(voiceWords('goOn', locale), locale)] : [])];
    return { say, patch: { said: say, silent: 0, rest: rest.length > 0 ? rest : undefined } };
  }

  async step(scope: TenantScope, step: StepOf): Promise<Outcome> {
    const { call, caught } = step;
    if (!call.agreed) return this.#notice(scope, step);
    switch (caught.kind) {
      case 'nothing':
        return this.#silence(scope, step);
      case 'lost':
        return this.#lost(call);
      case 'keys':
        return this.#keys(scope, step, caught.keys);
      case 'words': {
        if (call.rest && !call.question && saysGoOn(caught.text)) return this.#goOn(call, call.rest);
        const { certainty } = caught;
        // The question before was played whole, and only then was anything listened to.
        return this.#turn(scope, step, { kind: 'text', text: caught.text, heard: { ...(certainty === undefined ? {} : { certainty }), ...(call.question?.id === undefined ? {} : { after: call.question.id }) } });
      }
    }
  }
}
