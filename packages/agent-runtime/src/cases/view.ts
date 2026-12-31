/** What a customer is given of their cases: where the open one stands, and what was said to them since they last fetched it. Decision 0123. */
import { ErrorCodes, PlatformError, type AuthLevel, type CustomerRef, type HandoffMessage, type HandoffView, type Locale, type TenantScope } from '@ameen/kernel';
import { say } from '../messages.js';
import type { Switches } from '../switches.js';
import type { Cases } from './cases.js';
import { allGiven, isGiven, reaches } from './fold.js';
import type { CaseState, Said } from './types.js';
import { LEAVE, titled, wordsOf } from './words.js';

/** How soon a client asks again: while a person has the case, and while it waits. */
const TAKEN_MS = 4000;
const WAITING_MS = 15_000;

/** The cases of a customer or a conversation, as they were found. */
export interface Found {
  readonly open?: CaseState;
  readonly ended: readonly CaseState[];
}
interface Entry {
  readonly state: CaseState;
  readonly said: Said;
  /** The ids of messages before it that they are not given with it, the first of each case. */
  readonly behind?: readonly string[];
}
export interface Shown {
  readonly view: HandoffView | undefined;
  /** What the customer has once this was given to them. */
  readonly given: readonly Entry[];
}

/** For an answer that could not find out. That is not the same as nothing. */
export const NOT_KNOWN: Shown = { view: { state: 'unknown', messages: [], askAgainMs: WAITING_MS }, given: [] };

const idOf = ({ state, said }: Entry): string => `${state.id}.${said.sequence}`;
const entriesOf = ({ open, ended }: Found): Entry[] => [...ended, ...(open ? [open] : [])].flatMap((state) => state.said.map((said) => ({ state, said })));
const isFetched = ({ state, said }: Entry): boolean => isGiven(state, said.sequence);

/** The messages that waited when this one was given. */
const waitedFor = ({ state, said }: Entry): string[] => state.past.flatMap(({ sequence, behind }) => (sequence === said.sequence ? behind : []));

/**
 * What of these somebody at this level may be given, in the order it was said. From the first of a
 * case they may not, what a person wrote in that case waits with it. What became of the case does
 * not, nor anything of another case: nobody is left to believe that a person answers, or that
 * nobody does. One that was fetched before, by whoever was signed in for it, holds nothing back.
 */
function upTo(entries: readonly Entry[], level: AuthLevel): { readonly shown: Entry[]; readonly blocked: boolean } {
  const shown: Entry[] = [];
  const held = new Map<string, string>();
  for (const entry of entries) {
    const { state: { id }, said } = entry;
    const may = reaches(level, said.level);
    if (!may && !isFetched(entry) && !held.has(id)) held.set(id, idOf(entry));
    if (may && (said.what !== 'message' || !held.has(id))) shown.push(held.size === 0 ? entry : { ...entry, behind: [...held.values()] });
  }
  return { shown, blocked: held.size > 0 };
}

/** What a client has that names this one as its last. One it was given past a message that waited says nothing of that message, nor of what a person wrote after it in its case. */
function hadWith(entries: readonly Entry[], place: number, level: AuthLevel): Entry[] {
  const named = entries[place];
  const waited = named ? waitedFor(named) : [];
  const from = new Map(entries.flatMap((entry, index) => (waited.includes(idOf(entry)) ? [[entry.state.id, index]] : [])));
  return upTo(entries.slice(0, place + 1), level).shown.filter((entry) => entry.said.what !== 'message' || entries.findIndex((one) => idOf(one) === idOf(entry)) < (from.get(entry.state.id) ?? Infinity));
}

/** What is new for a client whose last is at `place`: what stands behind that, and what did not come with it. What it has from the time when that one, or one before it in its case, waited is not new. */
function newSince(entries: readonly Entry[], place: number, level: AuthLevel): Entry[] {
  const named = entries[place];
  if (!named) return entries.filter((entry) => !isFetched(entry));
  const had = new Set(hadWith(entries, place, level).map(idOf));
  const late = new Set(entries.slice(0, place + 1).filter(({ state }) => state.id === named.state.id).map(idOf));
  return entries.filter((entry, index) => (index <= place ? !isFetched(entry) && !had.has(idOf(entry)) : !isFetched(entry) || !waitedFor(entry).some((id) => late.has(id))));
}

/** Where things stand, and what is new since `after`, or since the last that was fetched. `without`: said by the answer itself. */
export function shownOf(found: Found, { level, locale, after, without }: { readonly level: AuthLevel; readonly locale: Locale; readonly after?: string; readonly without?: string }): Shown {
  const entries = entriesOf(found);
  const place = after === undefined ? -1 : entries.findIndex((entry) => idOf(entry) === after);
  const { shown, blocked } = upTo(newSince(entries, place, level), level);
  const { open } = found;
  if (!open && shown.length === 0 && !blocked) return { view: undefined, given: [] };
  const messages = shown.filter((entry) => idOf(entry) !== without).map((entry): HandoffMessage => ({ id: idOf(entry), at: entry.said.at, from: entry.said.what === 'message' ? 'person' : 'platform', name: titled(entry.said.title, locale, entry.state.queue), text: wordsOf(entry.said, entry.state, locale) }));
  const view: HandoffView = {
    state: open ? (open.phase === 'taken' ? 'taken' : 'waiting') : 'none', ...(open ? { queue: titled(open.title, locale, open.queue) } : {}), messages, ...(blocked ? { signIn: say('caseSignIn', locale) } : {}),
    ...(open ? { leave: { id: LEAVE, label: say('caseLeave', locale) }, askAgainMs: open.phase === 'taken' ? TAKEN_MS : WAITING_MS } : {}),
  };
  return { view, given: shown };
}

/** Counts these as fetched. A case that has ended and has nothing more to say is no longer named. Should this fail, they are given once more. */
export async function fetched(cases: Cases, scope: TenantScope, given: readonly Entry[]): Promise<void> {
  for (const id of new Set(given.map(({ state }) => state.id))) {
    const mine = given.filter(({ state }) => state.id === id);
    const state = await cases.change(scope, id, (now) => {
      const has = (sequence: number): boolean => isGiven(now, sequence) || mine.some(({ said }) => said.sequence === sequence);
      const gap = now.said.findIndex(({ sequence }) => !has(sequence));
      const upTo = gap === 0 ? now.fetched : Math.max(now.fetched, now.said.at(gap < 0 ? -1 : gap - 1)?.sequence ?? 0);
      const also = mine.map(({ said }) => said.sequence).filter((sequence) => sequence > upTo && !isGiven(now, sequence));
      return upTo > now.fetched || also.length > 0 ? [{ type: 'fetched', data: { upTo, ...(also.length > 0 ? { also } : {}) } }] : undefined;
    });
    if (state?.phase === 'closed' && allGiven(state)) await cases.store.told(scope, state);
  }
}

/**
 * Makes sure that what goes past a message that waits is known as that before it is given: whoever
 * names it later must not make that message count as fetched. It does not count as fetched by
 * this. Where it cannot be written, it waits as well.
 */
export async function sureOf(cases: Cases, scope: TenantScope, shown: Shown): Promise<Shown> {
  const past = shown.given.filter(({ behind }) => behind !== undefined);
  if (past.length === 0 || !shown.view) return shown;
  const write = async (): Promise<void> => {
    for (const id of new Set(past.map(({ state }) => state.id))) {
      await cases.change(scope, id, (now) => {
        const fresh = past.filter(({ state }) => state.id === id).flatMap(({ said, behind = [] }) => {
          const known = waitedFor({ state: now, said });
          const more = behind.filter((one) => !known.includes(one));
          return more.length > 0 ? [{ sequence: said.sequence, behind: more }] : [];
        });
        return fresh.length > 0 ? [{ type: 'passed', data: { past: fresh } }] : undefined;
      });
    }
  };
  if (await write().then(() => true, () => false)) return shown;
  const ids = new Set(past.map(idOf));
  return { view: { ...shown.view, messages: shown.view.messages.filter(({ id }) => !ids.has(id)) }, given: shown.given.filter((entry) => !past.includes(entry)) };
}

export interface MessagesAsked {
  readonly sessionId: string;
  readonly customer: CustomerRef;
  readonly locale: Locale;
  /** The last message the client has. Everything up to it counts as fetched from now on. */
  readonly after?: string;
}

/** Answers a client that waits. It is no turn: nothing is recorded but what was fetched. */
export async function messagesOf(cases: Cases, switches: Switches, scope: TenantScope, { sessionId, customer, locale, after }: MessagesAsked): Promise<HandoffView> {
  if ((await switches.mode(scope)) === 'stopped') throw new PlatformError(ErrorCodes.UNAVAILABLE, 'runtime: the tenant is stopped');
  const { version } = await cases.settings(scope);
  if (version === 0) return { state: 'none', messages: [] };
  const found = await cases.store.of(scope, cases.store.keyOf(scope, customer.id, cases.nameOf(scope, sessionId)));
  if (after !== undefined) {
    const entries = entriesOf(found);
    // Only what somebody at this level was given counts: another level cannot make what waits for it go away.
    const had = hadWith(entries, entries.findIndex((entry) => idOf(entry) === after), customer.authLevel);
    await fetched(cases, scope, had.filter((entry) => !isFetched(entry)));
  }
  const shown = await sureOf(cases, scope, shownOf(found, { level: customer.authLevel, locale, ...(after === undefined ? {} : { after }) }));
  return shown.view ?? { state: 'none', messages: [] };
}
