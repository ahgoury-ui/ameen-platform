/**
 * The work behind a notice, done by a job of the store: one line at a time, the oldest message
 * first, each brought to its end however often a process stops in between. What an answer says is
 * written down before any of it is sent. Decision 0124.
 */
import { ErrorCodes, isPlatformError, isoTimestamp, type AuditLedgerPort, type Clock, type ErasurePort, type JsonObject, type Tenant, type TenantScope } from '@ameen/kernel';
import { localeOf } from './answers.js';
import type { Inbox, Item, Parcel, Waiting } from './inbox.js';
import { signedInNow, type People, type Person } from './people.js';
import { unlessErased } from './personal.js';
import { isOpen, refOf, type Sending } from './sender.js';
import type { SettingsStore, WhatsAppSettings } from './settings.js';
import { NotNow, personMessages, type Outcome } from './talk.js';

export interface RunDeps {
  readonly settings: Pick<SettingsStore, 'current'>;
  readonly people: People;
  readonly inbox: Inbox;
  readonly sender: Sending;
  readonly talk: (scope: TenantScope, line: string, person: Person, item: Item) => Promise<Outcome>;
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
    return [...parcels, ...outcome.messages.map((message, index) => ({ ref: refOf(line, `${item.asked ? 'b' : 'a'}.${item.id}.${index}`), of: 'answer', message }))];
  }

  /** What a message makes of the conversation is written before the answer is, and the answer before it is sent. */
  async #answer(scope: TenantScope, line: string, waiting: Waiting, person: Person): Promise<Waiting> {
    const { talk, people, inbox } = this.#deps;
    const { item } = waiting;
    const outcome = await talk(scope, line, person, item);
    const out = await this.#parcelsOf(scope, line, item, outcome);
    const refs = out.filter(({ of }) => of === 'answer').map(({ ref }) => ref);
    await people.change(scope, line, ({ card, last, ...rest }) => {
      const kept = outcome.card === undefined ? card : (outcome.card ?? undefined);
      const latest = outcome.turn ? { startedAt: outcome.turn.startedAt, refs } : last;
      return { ...rest, ...(refs.length > 0 ? { noticed: true } : {}), ...(kept ? { card: kept } : {}), ...(latest ? { last: latest } : {}) };
    });
    const lastOfPeople = outcome.people?.at(-1)?.id;
    return inbox.write(scope, waiting, { ...item, state: 'answered', out, ...(outcome.held ? { holds: true } : {}), ...(lastOfPeople === undefined ? {} : { people: lastOfPeople }) });
  }

  /** `false` when something of it waits. */
  async #sendAll(scope: TenantScope, line: string, { item }: Waiting, person: Person, set: WhatsAppSettings): Promise<boolean> {
    const { sender, given, people } = this.#deps;
    const broken = new Set<string>();
    for (const { ref, of, message } of item.out ?? []) {
      if (broken.has(of)) continue;
      // Erased in between: nothing more is said to them.
      if (!(await people.get(scope, line))) return true;
      const went = await sender.send(scope, set, { line, ref, to: person.to, wroteAt: person.at, message });
      if (went.how === 'waits') return false;
      // A question whose first part did not arrive is not asked.
      if (went.how !== 'sent') broken.add(of);
    }
    // Nobody asks for messages here as a page does: what arrived is told to the case. Should this fail, it is given once more, and is known by its name.
    if (item.people !== undefined && ![...broken].some((of) => of !== 'answer')) await given(scope, line, (await people.get(scope, line)) ?? person, item.people).catch(() => undefined);
    return true;
  }

  async #one(scope: TenantScope, line: string, found: Waiting): Promise<'done' | 'later'> {
    const { settings, people, inbox, tenant } = this.#deps;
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
    if (item.state === 'new') {
      if (!isOpen(item.at, this.#now())) return over('too_late');
      const locale = localeOf(tenant(), item.content.kind === 'text' ? item.content.text : undefined, person.locale);
      try {
        waiting = await this.#answer(scope, line, waiting, locale === person.locale ? person : ((await people.change(scope, line, (old) => ({ ...old, locale }))) ?? person));
      } catch (error) {
        if (!(error instanceof NotNow)) throw error;
        await inbox.write(scope, waiting, { ...item, tries: (item.tries ?? 0) + 1, ...(error.failedTurn === undefined ? {} : { failedTurn: error.failedTurn }) });
        return 'later';
      }
    }
    if (!(await this.#sendAll(scope, line, waiting, person, set))) return 'later';
    if (waiting.item.holds !== true) return over();
    const { out: _sent, holds: _held, people: _people, ...rest } = waiting.item;
    await inbox.write(scope, waiting, { ...rest, state: 'held', asked: true });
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
