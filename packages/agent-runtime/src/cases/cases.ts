/**
 * How a request comes to people: a case is opened, or added to the one there is, and only then the
 * customer is told. Opening one again for the same turn or the same step of a run finds the first,
 * so it is repeated when the store fails in between. Decision 0123.
 */
import { AUTH_LEVELS, sessionName, tenantIdOf, type AuthLevel, type ChannelRef, type CryptoRegistry, type JsonObject, type KeyValueStore, type Locale, type Tenant, type TenantScope } from '@ameen/kernel';
import { say } from '../messages.js';
import type { RuntimeOptions } from '../types.js';
import { hasRoom } from './fold.js';
import { historyOf, sessionsOf } from './history.js';
import { queueOf, timesOf, type Handoff, type HandoffSettings } from './settings.js';
import { CaseMoved, CasesFull, type CaseStore } from './store.js';
import { CASE_BOUNDS, type CaseEvent, type CaseReason, type CaseState, type CaseWhy, type Line, type Opening } from './types.js';
import { standing, titled } from './words.js';

const TRIES = 3;

export interface CasesDeps {
  readonly options: Pick<RuntimeOptions, 'ledger' | 'erasures' | 'timeZone' | 'model' | 'wording'>;
  readonly store: CaseStore;
  readonly handoff: Handoff;
  readonly kv: KeyValueStore;
  readonly crypto: CryptoRegistry;
  readonly now: () => number;
}

/** Whose request it is, as far as the platform knows. */
export interface Whose {
  readonly customerId?: string;
  readonly persons: readonly string[];
  readonly level: AuthLevel;
  readonly locale: Locale;
  /** The id of the session, which is kept nowhere: only its name is. */
  readonly session?: string;
  /** The keys of the records of the sessions whose last exchanges go along. Without it, those of the customer. */
  readonly sessionKeys?: readonly string[];
  readonly channel?: ChannelRef;
  readonly stamp?: string;
}

export interface Asked {
  /** What the id of the case is made from: the turn, or the run with its step. */
  readonly seed: string;
  readonly why: CaseWhy;
  readonly queue?: string;
  readonly about: Pick<CaseReason, 'turn' | 'run' | 'action' | 'receipt'>;
  /** What else of the same turn comes to people. */
  readonly also?: readonly Omit<Asked, 'seed' | 'message' | 'also'>[];
  /** The message that led to it. */
  readonly message?: Line;
}
interface Joined {
  readonly state: CaseState;
  /** `full`: it had no room for the message; `nothing`: no message came, and it holds no more reasons. */
  readonly added: 'added' | 'full' | 'nothing';
}

export interface Handed {
  /** `nobody`: the tenant has no queues; `failed`: it could not be kept, or no place is left. */
  readonly how: 'opened' | 'joined' | 'nobody' | 'failed';
  /** What the customer is told of it, beside what it is about. */
  readonly text: string;
  readonly caseId?: string;
}

export class Cases {
  readonly #deps: CasesDeps;

  constructor(deps: CasesDeps) {
    this.#deps = deps;
  }

  get store(): CaseStore {
    return this.#deps.store;
  }
  get now(): number {
    return this.#deps.now();
  }
  at(): string {
    return new Date(this.#deps.now()).toISOString();
  }

  settings(scope: TenantScope): Promise<{ readonly settings: HandoffSettings | null; readonly version: number }> {
    return this.#deps.handoff.get(scope);
  }

  nameOf(scope: TenantScope, session: string): string {
    return sessionName(this.#deps.crypto, tenantIdOf(scope), session);
  }

  zoneOf(tenant: Tenant): { readonly zone?: string } {
    try {
      const zone = this.#deps.options.timeZone?.(tenant);
      return typeof zone === 'string' && zone !== '' ? { zone } : {};
    } catch {
      return {};
    }
  }

  /** The id of the case of a turn or a step: the same however often it is asked for. */
  idOf(scope: TenantScope, seed: string): string {
    const { value } = this.#deps.crypto.hash('sha-256', `ameen.case-v1\n${tenantIdOf(scope)}\n${seed}`);
    return `case_${value.replace(/[^A-Za-z0-9]/g, '0').slice(0, 26)}`;
  }

  async audit(scope: TenantScope, caseId: string, type: string, data: JsonObject, actor: { readonly kind: 'system' | 'staff' | 'customer'; readonly id: string } = { kind: 'system', id: 'agent-runtime' }): Promise<number> {
    const { sequence } = await this.#deps.options.ledger.append(scope, { type, actor, subject: `case:${caseId}`, data, occurredAt: this.at() });
    return sequence;
  }

  /** Writes to the ledger what is about to be done. However often that is tried again, one record says it, as long as it says the same. */
  recorder(scope: TenantScope, caseId: string, actor?: Parameters<Cases['audit']>[4]): (type: string, data: JsonObject) => Promise<number> {
    const written = new Map<string, number>();
    return async (type, data) => {
      const name = JSON.stringify([type, data]);
      const sequence = written.get(name) ?? (await this.audit(scope, caseId, type, data, actor));
      written.set(name, sequence);
      return sequence;
    };
  }

  /** How many cases of the queue wait since longer, up to a number that is said as "or more". Not known when the store does not say. */
  async aheadOf(scope: TenantScope, state: CaseState): Promise<{ readonly ahead?: number }> {
    if (state.phase !== 'waiting') return {};
    try {
      const { rows } = await this.store.rows(scope, { where: { state: 'waiting', queue: state.queue }, orderBy: { field: 'since', direction: 'asc' }, limit: CASE_BOUNDS.ahead + 1 });
      return { ahead: rows.filter(({ id, since }) => id !== state.id && since < state.opening.at).length };
    } catch {
      return {};
    }
  }

  async standing(scope: TenantScope, tenant: Tenant, state: CaseState, how: Parameters<typeof standing>[1], locale: Locale, settings?: HandoffSettings | null): Promise<string> {
    return standing(state, how, { settings: settings === undefined ? (await this.settings(scope)).settings : settings, locale, now: this.#deps.now(), ...this.zoneOf(tenant), ...(await this.aheadOf(scope, state)) });
  }

  /** Brings a request to people, as far as the tenant has any, and says what is true of it then. Rejects only when nothing can be said. */
  async handOn(scope: TenantScope, tenant: Tenant, asked: Asked, whose: Whose): Promise<Handed> {
    const { settings } = await this.settings(scope);
    if (!settings) return { how: 'nobody', text: say('nobodyTold', whose.locale) };
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { state, how, added } = await this.#opened(scope, settings, asked, whose);
        // Whom a person answers hears that, and not that something was added which was not.
        const text = added !== 'added' && state.phase === 'taken' ? say('caseTaken', whose.locale, { queue: titled(state.title, whose.locale, state.queue) })
          : await this.standing(scope, tenant, state, how === 'opened' ? 'caseOpened' : added === 'added' ? 'caseJoined' : 'caseWaits', whose.locale, settings);
        return { how, caseId: state.id, text: added === 'full' ? `${text} ${say('caseNoRoom', whose.locale)}` : text };
      } catch (error) {
        // What a try before this one left is found by the next: it is only then known that nobody has it when no try got through and none is there.
        const known = error instanceof CasesFull || (attempt >= TRIES && !(await this.store.read(scope, this.idOf(scope, asked.seed))));
        if (known) return { how: 'failed', text: say('nobodyHas', whose.locale) };
        if (attempt >= TRIES) throw error;
      }
    }
  }

  async #opened(scope: TenantScope, settings: HandoffSettings, asked: Asked, whose: Whose): Promise<Joined & { readonly how: 'opened' | 'joined' }> {
    const { store } = this;
    const { customerId, persons, locale, session } = whose;
    const id = this.idOf(scope, asked.seed);
    const name = session === undefined ? '' : this.nameOf(scope, session);
    const key = store.keyOf(scope, customerId, name);
    const { queue, asked: other } = queueOf(settings, asked.queue);
    const reason: CaseReason = { why: asked.why, at: this.at(), ...(other === undefined ? {} : { asked: other }), ...asked.about };
    const reasonsFor = (state: CaseState): CaseReason[] => [asked, ...(asked.also ?? [])].map((one) => {
      // Where it would have gone is said when the case is not there.
      const wanted = queueOf(settings, one.queue);
      const elsewhere = wanted.asked ?? (one.queue !== undefined && wanted.queue.name !== state.queue ? wanted.queue.name : undefined);
      return { why: one.why, at: this.at(), ...(elsewhere === undefined ? {} : { asked: elsewhere }), ...one.about };
    });
    const { open } = await store.of(scope, key);
    if (open && open.id !== id) return { ...(await this.#join(scope, open, reasonsFor(open), asked.message)), how: 'joined' };
    const there = open ?? (await store.read(scope, id));
    if (there) return { ...(there.phase === 'closed' ? { state: there, added: 'added' } : await this.#join(scope, there, reasonsFor(there), undefined)), how: 'opened' };
    const { lines, missing } = await this.#before(scope, whose, asked.message);
    const level = lines.reduce((highest, line) => (AUTH_LEVELS.indexOf(line.level) > AUTH_LEVELS.indexOf(highest) ? line.level : highest), whose.level);
    // The record first: one that no case names had no effect.
    const record = await this.audit(scope, id, 'runtime.case.opened', { why: asked.why, queue: queue.name, ...(other === undefined ? {} : { asked: other }), ...asked.about, ...(customerId === undefined ? {} : { customerId }), lines: lines.length });
    const opening: Opening = {
      id, key, queue: queue.name, title: queue.title, reason, ...(customerId === undefined ? {} : { customerId }), persons, ...(name === '' ? {} : { session: name }), ...(whose.channel ? { channel: whose.channel } : {}),
      level, ...(level === whose.level ? {} : { here: whose.level }), locale, times: timesOf(settings), lines, ...(missing ? { missing: true as const } : {}), record, ...(whose.stamp === undefined ? {} : { stamp: whose.stamp }),
    };
    const { state, how } = await store.open(scope, opening);
    const { model, wording } = this.#deps.options;
    if (how === 'opened' && model && wording === 'model') await store.askWords(scope, id).catch(() => undefined);
    if (how !== 'opened') return { ...(await this.#join(scope, state, reasonsFor(state), asked.message)), how: 'joined' };
    return { ...(state.phase === 'closed' ? { state, added: 'added' } : await this.#join(scope, state, reasonsFor(state), undefined)), how };
  }

  /** What was said before, and the message itself. */
  async #before(scope: TenantScope, { sessionKeys, customerId }: Whose, message: Line | undefined): Promise<{ readonly lines: readonly Line[]; readonly missing: boolean }> {
    const { kv, crypto } = this.#deps;
    const sessions = sessionKeys ?? (customerId === undefined ? [] : await sessionsOf(kv, crypto, scope, customerId));
    const { lines, missing } = await historyOf(kv, scope, sessions, this.at());
    const all = [...lines.filter(({ key }) => key !== message?.key), ...(message ? [message] : [])];
    let chars = all.reduce((sum, { text }) => sum + text.length, 0);
    let cut = 0;
    while (chars > CASE_BOUNDS.chars / 2) chars -= all[(cut += 1) - 1]?.text.length ?? 0;
    return { lines: all.slice(cut), missing: missing || cut > 0 };
  }

  /** Other reasons for the case there is, as many as it holds, and the message when there is room for it: the last places are for staff. The same one twice is one. */
  async #join(scope: TenantScope, state: CaseState, given: readonly CaseReason[], message: Line | undefined): Promise<Joined> {
    const same = (one: CaseReason, two: CaseReason): boolean => one.why === two.why && one.turn === two.turn && one.run === two.run && one.action === two.action && one.receipt === two.receipt;
    const others = given.filter((reason) => !state.reasons.some((one) => same(one, reason)));
    const reasons = others.slice(0, CASE_BOUNDS.reasons - state.reasons.length);
    const line = message && !state.lines.some(({ key }) => key === message.key) ? message : undefined;
    const fits = line === undefined || hasRoom(state, line.from, line.text);
    const added = !fits ? 'full' : message || reasons.length === others.length ? 'added' : 'nothing';
    const events: CaseEvent[] = [...(line && fits ? [{ type: 'line' as const, data: line }] : []), ...reasons.map((data) => ({ type: 'reason' as const, data }))];
    if (events.length === 0) return { state, added };
    for (const { why, turn, run, receipt } of reasons) await this.audit(scope, state.id, 'runtime.case.reason', { why, ...(turn === undefined ? {} : { turn }), ...(run === undefined ? {} : { run }), ...(receipt === undefined ? {} : { receipt }) });
    return { state: await this.store.add(scope, state, ...events), added };
  }

  /** Changes a case over what it is at that moment, however often somebody else is quicker. `change` says what to add, or that there is nothing to add any more. */
  async change(scope: TenantScope, id: string, change: (state: CaseState) => Promise<readonly CaseEvent[] | undefined> | readonly CaseEvent[] | undefined): Promise<CaseState | undefined> {
    for (let attempt = 0; ; attempt += 1) {
      const state = await this.store.read(scope, id);
      if (!state) return undefined;
      const events = await change(state);
      if (!events || events.length === 0) return state;
      try {
        return await this.store.add(scope, state, ...events);
      } catch (error) {
        if (!(error instanceof CaseMoved) || attempt >= 20) throw error;
      }
    }
  }
}
