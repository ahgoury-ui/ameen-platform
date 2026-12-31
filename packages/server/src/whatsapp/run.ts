/**
 * The work behind a notice, done by a job of the store: one line at a time, the oldest message
 * first, each brought to its end however often a process stops in between. What an answer says is
 * written down before any of it is sent. Decision 0124.
 */
import { ErrorCodes, isPlatformError, isoTimestamp, type AuditLedgerPort, type Clock, type ErasurePort, type JsonObject, type Tenant, type TenantScope } from '@ameen/kernel';
import { textMessages, words, type OutMessage } from '@ameen/channels';
import { localeOf } from './answers.js';
import type { Inbox, Item, Parcel, Then, Waiting } from './inbox.js';
import { signedInNow, type People, type Person } from './people.js';
import { unlessErased } from './personal.js';
import { isOpen, refOf, type Sending } from './sender.js';
import type { SettingsStore, WhatsAppSettings } from './settings.js';
import type { Signing } from './signing.js';
import { NotNow, personMessages, type Outcome } from './talk.js';

export interface RunDeps {
  readonly settings: Pick<SettingsStore, 'current'>;
  readonly people: People;
  readonly inbox: Inbox;
  readonly sender: Sending;
  readonly talk: (scope: TenantScope, line: string, person: Person, item: Item) => Promise<Outcome>;
  readonly signing: Pick<Signing, 'awaits' | 'end'>;
  /** Says that something waits, with the way to sign in. */
  readonly waits: (scope: TenantScope, line: string, person: Person) => Promise<readonly OutMessage[]>;
  /** Counts these messages of people as given. */
  readonly given: (scope: TenantScope, line: string, person: Person, last: string) => Promise<unknown>;
  readonly tenant: () => Tenant;
  readonly erasures: ErasurePort;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly clock: Clock;
  readonly leaseMs: number;
  readonly digest: (id: string) => string;
}
/** `busy`: another server answers the line. `later`: something is left that cannot be done now. */
export type Ran = 'done' | 'busy' | 'later';

const ARRIVED: readonly string[] = ['taken', 'sent', 'delivered', 'read'];

class Run {
  readonly #deps: RunDeps;

  constructor(deps: RunDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.clock.now();
  }

  #note(scope: TenantScope, line: string, reason: string): Promise<unknown> {
    return this.#deps.ledger.append(scope, { type: 'whatsapp.message.not_answered', actor: { kind: 'system', id: 'server' }, subject: line, data: { reason } satisfies JsonObject, occurredAt: isoTimestamp(this.#deps.clock) });
  }

  /** What people wrote goes by itself, under the name it has wherever it is sent from, so that it arrives once. */
  async #parcelsOf(scope: TenantScope, line: string, item: Item, outcome: Outcome): Promise<Parcel[]> {
    const { sender, digest } = this.#deps;
    const parcels: Parcel[] = [];
    for (const message of outcome.people ?? []) {
      const of = `m.${digest(message.id)}`;
      const before = await sender.get(scope, refOf(line, `${of}.0`));
      if (before && ARRIVED.includes(before.state)) continue;
      const name = before === undefined ? of : `${of}.${item.id}`;
      parcels.push(...personMessages(message).map((one, index) => ({ ref: refOf(line, `${name}.${index}`), of, message: one })));
    }
    return [...parcels, ...outcome.messages.map((message, index) => ({ ref: refOf(line, `${item.round === undefined ? 'a' : `b${item.round}`}.${item.id}.${index}`), of: 'answer', message }))];
  }

  /** The answer is written before the conversation is changed by it, and that before any of it is sent. */
  async #answer(scope: TenantScope, line: string, waiting: Waiting, person: Person): Promise<Waiting> {
    const { talk, inbox } = this.#deps;
    const { item } = waiting;
    const outcome = await talk(scope, line, person, item);
    const { messages: _messages, people = [], card, startedAt, held, madeFor, asked, reminded, toldAt, wrong, leaves } = outcome;
    const out = await this.#parcelsOf(scope, line, item, outcome);
    const refs = out.filter(({ of }) => of === 'answer').map(({ ref }) => ref);
    const then: Then = {
      session: madeFor?.session ?? person.sessionId, ...(card === undefined ? {} : { card }), ...(typeof startedAt === 'number' ? { last: { startedAt, refs } } : startedAt === null ? { last: null } : {}), ...(refs.length > 0 ? { noticed: true } : {}),
      ...(asked ? { asked } : {}), ...(reminded ? { reminded } : {}), ...(toldAt === undefined ? {} : { toldAt }), ...(wrong ? { wrong } : {}), ...(leaves === undefined ? {} : { leaves }),
    };
    const lastOfPeople = people.at(-1)?.id;
    return inbox.write(scope, waiting, { ...item, state: 'answered', out, then, ...(madeFor ? { madeFor } : {}), ...(held ? { holds: true } : {}), ...(lastOfPeople === undefined ? {} : { people: lastOfPeople }) });
  }

  /** What was written down with the answer. Whoever takes the message up again does it again, and nothing changes. */
  async #change(scope: TenantScope, line: string, { session, card, last, noticed, asked, reminded, toldAt, wrong, leaves }: Then): Promise<void> {
    const { people, signing } = this.#deps;
    await people.change(scope, line, (now) => {
      if (now.sessionId !== session) return undefined;
      const { card: oldCard, last: oldLast, awaits, ...rest } = now;
      const [kept, latest] = [card === undefined ? oldCard : card, last === undefined ? oldLast : last];
      const waits = wrong !== undefined && awaits?.digits === wrong.digits ? (wrong.tries === undefined ? undefined : { ...awaits, tries: wrong.tries }) : awaits;
      return { ...rest, ...(noticed ? { noticed } : {}), ...(asked ? { asked } : {}), ...(reminded ? { reminded } : {}), ...(toldAt === undefined ? {} : { toldAt }), ...(kept ? { card: kept } : {}), ...(latest ? { last: latest } : {}), ...(waits ? { awaits: waits } : {}) };
    });
    if (leaves !== undefined && (await people.get(scope, line))?.sessionId === session) await signing.end(scope, line, 'asked', leaves);
  }

  /** `waits`: the provider takes nothing now. `signed_out`: whoever it was made for is not signed in any more. */
  async #sendAll(scope: TenantScope, line: string, { item }: Waiting, person: Person, set: WhatsAppSettings): Promise<'sent' | 'waits' | 'signed_out'> {
    const { sender, given, people } = this.#deps;
    const broken = new Set<string>();
    for (const { ref, of, message } of item.out ?? []) {
      if (broken.has(of)) continue;
      const now = await people.get(scope, line);
      // Erased in between: nothing more is said to them.
      if (!now) return 'sent';
      // Looked at right before each is sent, as for the words of staff.
      if (item.madeFor !== undefined && !(signedInNow(now, this.#now()) && now.sessionId === item.madeFor.session)) return 'signed_out';
      const went = await sender.send(scope, set, { line, ref, to: person.to, wroteAt: person.at, message });
      if (went.how === 'waits') return 'waits';
      // A question whose first part did not arrive is not asked.
      if (went.how !== 'sent') broken.add(of);
    }
    // Nobody asks for messages here as a page does: what arrived is told to the case. Should this fail, it is given once more, and is known by its name.
    if (item.people !== undefined && ![...broken].some((of) => of !== 'answer')) await given(scope, line, (await people.get(scope, line)) ?? person, item.people).catch(() => undefined);
    return 'sent';
  }

  /** The answer stays until its customer signs in again, without its buttons: their question belongs to a conversation that is over. What people wrote is given again by the case. The line is told that something waits. */
  async #keep(scope: TenantScope, line: string, waiting: Waiting, person: Person): Promise<Waiting> {
    const { inbox, waits } = this.#deps;
    const { out = [], people: _people, holds: _holds, then: _then, madeFor, ...item } = waiting.item;
    const keeps = out.flatMap((one): Parcel[] => (one.of !== 'answer' || one.message.kind === 'link' ? [] : [{ ...one, message: { kind: 'text', text: one.message.text } }]));
    const ways = await waits(scope, line, person);
    const told = ways.length > 0 ? ways : textMessages(words('waits', person.locale));
    return inbox.write(scope, waiting, { ...item, keeps, ...(madeFor ? { keepsFor: madeFor } : {}), out: told.map((message, index) => ({ ref: refOf(line, `w.${item.id}.${index}`), of: 'told', message })) });
  }

  async #one(scope: TenantScope, line: string, found: Waiting): Promise<'done' | 'later'> {
    const { settings, people, inbox, signing, tenant } = this.#deps;
    let waiting = found;
    const { item } = waiting;
    const set = await settings.current(scope);
    const person = await people.get(scope, line);
    const over = async (reason?: string): Promise<'done'> => {
      if (reason !== undefined) await this.#note(scope, line, reason);
      await inbox.done(scope, line, waiting);
      return 'done';
    };
    // Erased: nothing is noted of it either.
    if (!person) {
      await inbox.forget(scope, line);
      return 'done';
    }
    // Answered before by a server that this notice overtook.
    if (item.state === 'new' && (await inbox.isDone(scope, line, item))) return over();
    if (!set) return over('channel_off');
    if (item.state === 'new' || item.state === 'begun') {
      if (!isOpen(item.at, this.#now())) return over('too_late');
      // From here on something may be done for it: until it is answered, no other message of the line comes before it.
      if (item.state === 'new') waiting = await inbox.write(scope, waiting, { ...item, state: 'begun', session: person.sessionId, ...(item.content.kind === 'text' && signing.awaits(person, item.content.text) ? { digits: true } : {}) });
      const locale = localeOf(tenant(), item.content.kind === 'text' ? item.content.text : undefined, person.locale);
      try {
        waiting = await this.#answer(scope, line, waiting, locale === person.locale ? person : ((await people.change(scope, line, (old) => ({ ...old, locale }))) ?? person));
      } catch (error) {
        if (!(error instanceof NotNow)) throw error;
        await inbox.write(scope, waiting, { ...waiting.item, tries: (item.tries ?? 0) + 1, ...(error.failedTurn === undefined ? {} : { failedTurn: error.failedTurn }) });
        return 'later';
      }
    }
    if (waiting.item.then) await this.#change(scope, line, waiting.item.then);
    let went = await this.#sendAll(scope, line, waiting, person, set);
    if (went === 'signed_out') {
      const now = await people.get(scope, line);
      if (!now) return over();
      waiting = await this.#keep(scope, line, waiting, now);
      went = await this.#sendAll(scope, line, waiting, now, set);
    }
    if (went === 'waits') return 'later';
    const { out: _sent, holds, keeps, keepsFor, then: _then, people: _people, session: _session, ...rest } = waiting.item;
    if (keeps !== undefined && keeps.length > 0) await inbox.write(scope, waiting, { ...rest, state: 'kept', out: keeps, ...(keepsFor ? { madeFor: keepsFor } : {}) });
    else if (holds) await inbox.write(scope, waiting, { ...rest, state: 'held', round: (rest.round ?? 0) + 1 });
    else return over();
    return 'done';
  }

  async line(scope: TenantScope, line: string): Promise<Ran> {
    const { inbox, people, sender, erasures, leaseMs } = this.#deps;
    const hold = await inbox.hold(scope, line, leaseMs);
    if (!hold) return 'busy';
    try {
      for (let waiting = await inbox.next(scope, line); waiting; waiting = await inbox.next(scope, line)) {
        // Each message has the whole time. Whoever lost the line leaves it to whoever has it.
        if (!(await hold.renew())) return 'busy';
        const signedIn = signedInNow(await people.get(scope, line), this.#now());
        if ((await unlessErased(erasures, { people, inbox, sender }, scope, line, signedIn?.customerId, () => this.#one(scope, line, waiting as Waiting))) === 'later') return 'later';
      }
      return 'done';
    } catch (error) {
      // An erasure runs, or somebody else wrote: what is left is looked at again.
      if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return 'later';
      throw error;
    } finally {
      await hold.release();
    }
  }
}

export function createRun(deps: RunDeps): (scope: TenantScope, line: string) => Promise<Ran> {
  const run = new Run(deps);
  return (scope, line) => run.line(scope, line);
}
