/** What a customer is given of their cases: where the open one stands, and what was said to them since they last fetched it. Decision 0123. */
import { ErrorCodes, PlatformError, type AuthLevel, type CustomerRef, type HandoffMessage, type HandoffView, type Locale, type TenantScope } from '@ameen/kernel';
import { say } from '../messages.js';
import type { Switches } from '../switches.js';
import type { Cases } from './cases.js';
import { reaches } from './fold.js';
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
}
export interface Shown {
  readonly view: HandoffView | undefined;
  /** What the customer has once this was given to them. */
  readonly given: readonly Entry[];
}

const idOf = ({ state, said }: Entry): string => `${state.id}.${said.sequence}`;
const entriesOf = ({ open, ended }: Found): Entry[] => [...ended, ...(open ? [open] : [])].flatMap((state) => state.said.map((said) => ({ state, said })));
const isFetched = ({ state, said }: Entry): boolean => said.sequence <= state.fetched;

/**
 * What of these somebody at this level may be given, in the order it was said, up to the first
 * they may not: what stands behind that waits with it. One that was fetched before, by whoever was
 * signed in for it, holds nothing back.
 */
function upTo(entries: readonly Entry[], level: AuthLevel): { readonly shown: Entry[]; readonly blocked: boolean } {
  const shown: Entry[] = [];
  for (const entry of entries) {
    if (reaches(level, entry.said.level)) shown.push(entry);
    else if (!isFetched(entry)) return { shown, blocked: true };
  }
  return { shown, blocked: false };
}

/** Where things stand, and what is new since `after`, or since the last that was fetched. `without`: said by the answer itself. */
export function shownOf(found: Found, { level, locale, after, without }: { readonly level: AuthLevel; readonly locale: Locale; readonly after?: string; readonly without?: string }): Shown {
  const entries = entriesOf(found);
  const place = after === undefined ? -1 : entries.findIndex((entry) => idOf(entry) === after);
  const { shown, blocked } = upTo(place < 0 ? entries.filter((entry) => !isFetched(entry)) : entries.slice(place + 1), level);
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
  const last = new Map(given.map(({ state, said }) => [state.id, said.sequence]));
  for (const [id, sequence] of last) {
    const state = await cases.change(scope, id, (now) => (now.fetched >= sequence ? undefined : [{ type: 'fetched', data: { upTo: sequence } }]));
    if (state?.phase === 'closed' && state.said.every((said) => said.sequence <= state.fetched)) await cases.store.told(scope, state);
  }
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
    const place = entries.findIndex((entry) => idOf(entry) === after);
    // Only what somebody at this level was given counts: another level cannot make what waits for it go away.
    const { shown } = upTo(entries.slice(0, place + 1), customer.authLevel);
    await fetched(cases, scope, shown.filter((entry) => !isFetched(entry)));
  }
  return shownOf(found, { level: customer.authLevel, locale, ...(after === undefined ? {} : { after }) }).view ?? { state: 'none', messages: [] };
}
