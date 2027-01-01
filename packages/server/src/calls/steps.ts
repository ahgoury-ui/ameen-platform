/**
 * The row of steps of a call. The record of the call says which step it waits for, and what came
 * with it is written there before anything is done: so a request that comes twice gets the same
 * script, one from earlier does nothing, and any server can go on where another one stopped. The
 * turn of a step has its number for a key, so its answer is the same however often it is asked
 * for. A slow answer is waited for by the provider asking again. Decision 0126.
 */
import type { Caught, Script, ScriptItem } from '@ameen/channels';
import { currentTenant, type CryptoRegistry, type ErasurePort, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import { errorFields, type Log } from '../log.js';
import { CODE_DIGITS, type Codes } from './codes.js';
import { Erased, awaitsDigits, signedInNow, unlessErased, type Call, type CallerIn, type Patch, type Records } from './record.js';
import type { CallSettings } from './settings.js';
import type { CallTime } from './time.js';
import { NotYet, sentence, type Outcome, type Talk } from './talk.js';

/** The provider waits five seconds at first. After this long it is told to ask again. */
export const FIRST_MS = 2500;
const NEXT_MS = 5000;
/** For so long the answer to one step is waited for. */
export const PATIENCE_MS = 60_000;
export const LONGEST_MS = 30 * 60_000;
export const PER_MINUTE = 30;
/** For so long whoever took a sign-in has to bring it on record. Then another one does. */
const DUE_MS = 10_000;
const MINUTE = 60_000;
const DAY = 86_400_000;
const RATE = 'server.rate';

export interface StepsDeps {
  readonly records: Records;
  readonly codes: Pick<Codes, 'spent' | 'missed'>;
  readonly talk: Pick<Talk, 'firstWords' | 'step'>;
  readonly erasures: ErasurePort;
  readonly time: CallTime;
  /** Whether the minutes that the plan of the tenant includes are used up. */
  readonly usedUp: (scope: TenantScope) => Promise<boolean>;
  readonly settings: { current(scope: TenantScope): Promise<CallSettings | undefined> };
  /** Whether a model may work for this tenant now. What the provider hears and says is the work of one. */
  readonly mayCallModel: (scope: TenantScope) => Promise<boolean>;
  readonly onSignedIn: (scope: TenantScope, key: string, who: Pick<CallerIn, 'customerId' | 'level'>) => Promise<void>;
  readonly kv: Pick<KeyValueStore, 'get' | 'increment'>;
  readonly crypto: Pick<CryptoRegistry, 'hash'>;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly onLimit: (scope: TenantScope, what: 'calls' | 'call_minutes') => void;
  readonly log: Log;
}

/** Ends when the work does, or after this long: `false` then. */
async function endsWithin(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work.then(() => true), new Promise<false>((resolve) => void (timer = setTimeout(resolve, ms, false)))]);
  } finally {
    clearTimeout(timer);
  }
}

export class Steps {
  readonly #deps: StepsDeps;
  /** What this server works on, by the step. Asked for again, it is waited for and not begun anew. */
  readonly #running = new Map<string, Promise<void>>();

  constructor(deps: StepsDeps) {
    this.#deps = deps;
  }

  #key(name: string, window: number): string {
    return `calls:${this.#deps.crypto.hash('sha-256', `${name}\n${window}`).value}`;
  }

  async #minutesOver(scope: TenantScope, set: CallSettings): Promise<boolean> {
    const used = (await this.#deps.kv.get<number>(scope, RATE, this.#key('seconds', Math.floor(this.#deps.now() / DAY))))?.value ?? 0;
    return used >= set.minutesPerDay * 60;
  }

  /** Counts what a call took since its last step. The operator of the tenant is told once a day that no more is taken. */
  async #took(scope: TenantScope, ms: number): Promise<void> {
    const { kv, now, settings, onLimit } = this.#deps;
    const seconds = Math.max(1, Math.ceil(ms / 1000));
    const total = await kv.increment(scope, RATE, this.#key('seconds', Math.floor(now() / DAY)), seconds, { ttlMs: 2 * DAY });
    const most = ((await settings.current(scope))?.minutesPerDay ?? Infinity) * 60;
    if (total >= most && total - seconds < most) onLimit(scope, 'call_minutes');
  }

  async #allowed(scope: TenantScope): Promise<CallSettings | undefined> {
    const set = await this.#deps.settings.current(scope);
    return set && (await this.#deps.mayCallModel(scope)) ? set : undefined;
  }

  /** A call that comes in. `undefined`: it has gone on already. */
  async begin(scope: TenantScope, name: string): Promise<Script | undefined> {
    const { records, talk, kv, now, onLimit } = this.#deps;
    const locale = currentTenant().defaultLocale;
    const key = await records.nameOf(scope, name);
    const again = ({ last }: Call): Script | undefined => (last.step === 0 ? last.script : undefined);
    const known = await records.get(scope, key);
    if (known) return again(known);
    const set = await this.#allowed(scope);
    if (!set) return [sentence('stopped', locale)];
    const count = await kv.increment(scope, RATE, this.#key('begun', Math.floor(now() / MINUTE)), 1, { ttlMs: 2 * MINUTE });
    if (count === PER_MINUTE + 1) onLimit(scope, 'calls');
    if (count > PER_MINUTE || (await this.#minutesOver(scope, set))) return [sentence('full', locale)];
    const said = await talk.firstWords(scope);
    const script: Script = [...said, { kind: 'listen', step: 1, locale, speech: false, one: true }];
    const begun = await records.begin(scope, key, { sessionId: records.newSession(), locale, begun: now(), at: now(), step: 1, last: { step: 0, script }, asked: 1, said, silent: 0, tries: 0 });
    if (begun) return script;
    const there = await records.get(scope, key);
    return there && again(there);
  }

  /** The call has ended. What still runs for it comes to its end; nobody hears it. */
  async over(scope: TenantScope, name: string): Promise<void> {
    const { records, now, time } = this.#deps;
    const key = await records.nameOf(scope, name);
    await this.#onRecord(scope, key);
    const call = await records.get(scope, key);
    if (call) await time.upTo(scope, key, call);
    if (call && (await records.forget(scope, key))) await this.#took(scope, now() - call.at);
  }

  /** The script of a step that was answered, for whoever asks for it again. */
  #again({ signedIn, last, locale, step, ended }: Call): Script {
    // Whoever it was made for is not signed in any more: it is told to nobody.
    if (signedIn && signedIn.until <= this.#deps.now()) return [sentence('signInOver', locale), ...(ended ? [] : [{ kind: 'listen', step, locale, speech: true, one: false } satisfies ScriptItem])];
    return last.script;
  }

  /** `undefined`: a step from earlier, or one nobody was asked for. */
  async step(scope: TenantScope, name: string, number: number, caught: Caught): Promise<Script | undefined> {
    const { records, now } = this.#deps;
    const key = await records.nameOf(scope, name);
    let isNew = false;
    const call = await records.change(scope, key, (found) => {
      isNew = found.step === number && !found.heard && !found.ended;
      // Words of somebody who has not agreed are not listened to. Should they come all the same, they are not even written down.
      return isNew ? { ...found, heard: { caught: found.agreed || caught.kind !== 'words' ? caught : { kind: 'nothing' }, at: now() } } : undefined;
    });
    if (!call) return [sentence('callOver', currentTenant().defaultLocale)];
    if (call.last.step === number) return this.#again(call);
    if (call.step !== number || call.ended) return undefined;
    const id = `${scope.tenantId} ${key} ${number}`;
    const waited = now() - (call.heard?.at ?? now());
    const early = waited > PATIENCE_MS ? { say: [sentence('notKnown', call.locale)], ends: true as const } : this.#running.has(id) ? undefined : await this.#refused(scope, call, isNew);
    if (early) await this.#commit(scope, key, number, early);
    else {
      const work = this.#running.get(id) ?? this.#begin(id, () => this.#work(scope, key, number));
      if (!(await endsWithin(work, isNew ? FIRST_MS : NEXT_MS))) return this.#wait(call, number, waited, isNew);
    }
    const after = await records.get(scope, key);
    if (!after) return [sentence('callOver', call.locale)];
    return after.last.step === number ? this.#again(after) : this.#wait(call, number, waited, isNew);
  }

  /** The provider asks for the step again. The caller hears at once that something happens, and now and then that it still does. */
  #wait({ locale }: Call, step: number, waited: number, isNew: boolean): Script {
    const says = isNew ? [sentence('working', locale)] : Math.floor(waited / NEXT_MS) % 3 === 2 ? [sentence('stillWorking', locale)] : [];
    return [...says, { kind: 'again', step, locale }];
  }

  #begin(id: string, run: () => Promise<void>): Promise<void> {
    const work = run().finally(() => this.#running.delete(id));
    this.#running.set(id, work);
    // Whoever asked may have gone on by then.
    work.catch((error: unknown) => this.#deps.log('error', 'call.step.failed', errorFields(error)));
    return work;
  }

  /** What stands before anything is done for a step. `isNew`: nothing was done for it yet, by any server. */
  async #refused(scope: TenantScope, call: Call, isNew: boolean): Promise<Outcome | undefined> {
    const { now, records } = this.#deps;
    const { locale, question, signedIn, begun } = call;
    if (signedIn && !signedInNow(call, now())) return signInOver(call, records.newSession());
    const open = question && isNew ? [sentence('notDone', locale)] : [];
    const set = await this.#allowed(scope);
    if (!set) return { say: [...(isNew ? open : [sentence('stoppedOpen', locale)]), sentence('stopped', locale)], ends: true };
    if (isNew && (now() - begun > LONGEST_MS || (await this.#minutesOver(scope, set)))) return { say: [...open, sentence('timeOver', locale)], ends: true };
    // What the plan includes is used up. Whoever is asked something, or waits for a person, goes on. Words and the key for a person go to the engine, which takes them for a person or for what is urgent and for nothing else.
    const waits = question !== undefined || call.value === true || call.person === true;
    if (isNew && !waits && !mayAskPeople(call) && (await this.#deps.usedUp(scope))) return { say: [sentence('usedUp', locale)], ends: true };
    return undefined;
  }

  async #work(scope: TenantScope, key: string, number: number): Promise<void> {
    const { records, codes, talk, erasures, wait } = this.#deps;
    await this.#onRecord(scope, key);
    const whose = (await records.get(scope, key))?.signedIn?.customerId;
    try {
      const stamp = whose === undefined ? undefined : await unlessErased(erasures.stamp(scope, whose));
      // Read after the stamp: whoever is erased from here on is not served by what was read.
      const call = await records.get(scope, key);
      if (!call?.heard || call.step !== number || call.ended || call.signedIn?.customerId !== whose) return;
      const { caught, at, failedTurn } = call.heard;
      const outcome = await talk.step(scope, { key, call, caught, at, ...(failedTurn === undefined ? {} : { failedTurn }), ...(stamp === undefined ? {} : { stamp }) });
      const { enters, missed } = outcome;
      // The way by which an erasure finds it comes before the call says so.
      if (enters) await records.link(scope, enters.who.customerId, key);
      const took = await this.#commit(scope, key, number, outcome);
      if (whose !== undefined && stamp !== undefined) await unlessErased(erasures.holds(scope, whose, stamp));
      // Another server took this step, and sees to the rest.
      if (!took) return;
      if (missed) await codes.missed(scope);
      if (!enters) return;
      await unlessErased(erasures.holds(scope, enters.who.customerId, enters.stamp));
      await this.#onRecord(scope, key, true);
      await codes.spent(scope, enters.who.customerId, enters.key);
    } catch (error) {
      if (error instanceof NotYet) {
        await records.change(scope, key, (now) => (now.step === number && now.heard ? { ...now, heard: { ...now.heard, failedTurn: error.failedTurn } } : undefined));
        return wait(500);
      }
      // An erasure began: nothing of this call stays, and nothing of it is said.
      if (error instanceof Erased) return void (await records.forget(scope, key));
      throw error;
    }
  }

  /**
   * Brings a sign-in on record. `mine`: this server took it. Otherwise whoever did is waited for,
   * and after a while this one does it. A server that stops between the record and the note that
   * it is there leaves two of them, and none where a call says nothing more and nobody says that
   * it has ended.
   */
  async #onRecord(scope: TenantScope, key: string, mine = false): Promise<void> {
    const { records, now, wait, onSignedIn } = this.#deps;
    for (let took = mine; ; ) {
      const due = (await records.get(scope, key))?.due;
      if (!due) return;
      if (took) {
        try {
          await onSignedIn(scope, key, due.who);
        } catch (error) {
          // Nobody has to wait for this one.
          await records.change(scope, key, (call) => (call.due ? { ...call, due: { ...call.due, at: 0 } } : undefined)).catch(() => undefined);
          throw error;
        }
        return void (await records.change(scope, key, ({ due: there, ...call }) => (there ? call : undefined)));
      }
      if (now() - due.at <= DUE_MS) await wait(250);
      else await records.change(scope, key, (call) => ((took = call.due?.at === due.at) ? { ...call, due: { ...due, at: now() } } : undefined));
    }
  }

  /** Writes what a step made of the call, once, and says whether it was this server that did. Whoever was signed in for it must be so still. */
  async #commit(scope: TenantScope, key: string, number: number, outcome: Outcome): Promise<boolean> {
    const { records, now, time } = this.#deps;
    let took: number | undefined;
    const before = await records.get(scope, key);
    if (!before || before.step !== number || before.ended) return false;
    // A step at which we end the call was of no use to anybody.
    const timed = outcome.ends ? {} : await time.upTo(scope, key, before);
    await records.change(scope, key, (call) => {
      took = undefined;
      if (call.step !== number || call.ended) return undefined;
      const { say, ends, patch, enters } = call.signedIn && !signedInNow(call, now()) ? signInOver(call, records.newSession()) : outcome;
      took = now() - call.at;
      const { heard: _heard, ...next } = { ...call, ...patch } as Call;
      const { locale, agreed } = next;
      const listen: ScriptItem = { kind: 'listen', step: number + 1, locale, speech: agreed === true, one: agreed !== true, ...(awaitsDigits({ ...next, step: number + 1 }) ? { digits: CODE_DIGITS } : {}) };
      return { ...next, ...timed, step: number + 1, at: now(), last: { step: number, script: ends ? say : [...say, listen] }, ...(enters ? { due: { at: now(), who: { customerId: enters.who.customerId, level: enters.who.level } } } : {}), ...(ends ? { ended: true } : {}) };
    });
    if (took !== undefined) await this.#took(scope, took);
    return took !== undefined;
  }

  /** When everything that was begun here has ended. */
  async settled(): Promise<void> {
    await Promise.allSettled(this.#running.values());
  }
}

/** What may still be a request for a person: words, also those that were lost, the key for one, the key to hear again how, and a first silence. And whoever did not agree yet is not turned away before they know that a person can be asked for. */
const mayAskPeople = ({ agreed, heard, silent }: Call): boolean => {
  const caught = heard?.caught;
  return agreed !== true || caught?.kind === 'words' || caught?.kind === 'lost' || (caught?.kind === 'keys' && (caught.keys === '0' || caught.keys === '*')) || (caught?.kind === 'nothing' && silent === 0);
};

/** The sign-in of the site has ended. Nothing of the conversation goes on, and nothing of an answer is told. */
function signInOver({ locale }: Call, sessionId: string): Outcome {
  const say = [sentence('signInOver', locale)];
  const patch: Patch = { said: say, silent: 0, sessionId, signedIn: undefined, question: undefined, value: undefined, rest: undefined, person: undefined, leave: undefined, after: undefined };
  return { say, patch };
}
