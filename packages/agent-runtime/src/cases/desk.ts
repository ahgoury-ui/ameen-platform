/**
 * What a member of staff does with cases: look, take one, write, note, put it back, end it. Who it
 * is and whether they may is asked at every act; only who has a case may do anything in it, and
 * nobody has their own. No act of theirs is a request for an action. Decision 0123.
 */
import { ErrorCodes, PlatformError, type ActorRef, type ErrorCode, type IdentityPort, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import type { RunStore } from '../runs/store.js';
import { asStaff, personsOf } from '../staff.js';
import type { RuntimeMode, RuntimeOptions } from '../types.js';
import { caseDetail, caseQuery, rowView, type CaseDetail, type CaseListOptions, type CaseView } from './detail.js';
import { hasRoom, rowOf } from './fold.js';
import { checkWords, holdsSecret } from './guards.js';
import { digestOfText, suggestedOf, suggestionsFor, type Suggestion } from './suggest.js';
import { canSend, lookAt, type TimesDeps } from './times.js';
import { CASE_BOUNDS, type CaseEvent, type CaseState, type Note } from './types.js';
import { wordCase, type WordingDeps } from './wording.js';

const HANDLE = 'conversations.handle';
/** For how long the same note of the same person is one that was pressed twice. */
const TWICE_MS = 60_000;

export interface ByDesk {
  readonly principal: Principal;
}
export interface SendInput extends ByDesk {
  readonly text: string;
  /** Made by the page for this message, so that pressing twice sends one. */
  readonly key: string;
  /** The writer was shown what kinds of personal data are in it, and said that they belong here. */
  readonly belongs?: boolean;
  /** The suggestion it was made from. */
  readonly suggestion?: string;
}
export type SendResult = { readonly sent: true } | { readonly sent: false; readonly why: 'card_number' | 'secret' } | { readonly sent: false; readonly why: 'belongs_here'; readonly kinds: readonly string[] };

/** Whether the note that was given with it is there. A case that has all the notes it holds is put back and ended all the same. */
export interface LeftWith {
  readonly noteKept: boolean;
}

export interface CaseDesk {
  /** Does what is due for a case, for the worker. */
  look(scope: TenantScope, job: { readonly caseId: string; readonly at?: number; readonly words?: boolean }): Promise<'done' | 'nothing' | 'gone'>;
  /** Cases a page at a time, without who the customer is. Who may see them is asked before this is called. */
  list(scope: TenantScope, options: CaseListOptions & ByDesk): Promise<{ readonly items: readonly CaseView[]; readonly cursor?: string }>;
  /** One case. Who may see it, and how much of it, is decided by whoever calls this: `yours` says whether they have it. */
  get(scope: TenantScope, caseId: string, by: ByDesk): Promise<CaseDetail>;
  take(scope: TenantScope, caseId: string, by: ByDesk): Promise<void>;
  /** The person says that they are still on it. */
  still(scope: TenantScope, caseId: string, by: ByDesk): Promise<void>;
  note(scope: TenantScope, caseId: string, input: ByDesk & { readonly text: string }): Promise<void>;
  send(scope: TenantScope, caseId: string, input: SendInput): Promise<SendResult>;
  /** What may be sent as an answer to the customer's last message. Nothing is sent by it. */
  suggest(scope: TenantScope, caseId: string, by: ByDesk): Promise<readonly Suggestion[]>;
  putBack(scope: TenantScope, caseId: string, input: ByDesk & { readonly queue?: string; readonly note?: string }): Promise<LeftWith>;
  end(scope: TenantScope, caseId: string, input: ByDesk & { readonly as: 'solved' | 'to_assistant'; readonly note?: string }): Promise<LeftWith>;
}

export interface DeskDeps extends TimesDeps, WordingDeps {
  readonly options: WordingDeps['options'] & Pick<RuntimeOptions, 'knowledge'>;
  readonly identity?: Pick<IdentityPort, 'authorize'>;
  readonly runs: Pick<RunStore, 'openOf'>;
}

const fail = (code: ErrorCode, reason: string): PlatformError => new PlatformError(code, `runtime: ${reason}`, { details: { reason } });
const staffOf = ({ id }: Principal): ActorRef & { readonly kind: 'staff' } => ({ kind: 'staff', id });
const words = (value: unknown, most: number, reason: string): string => {
  if (typeof value !== 'string' || value.trim() === '' || value.length > most) throw fail(ErrorCodes.VALIDATION_FAILED, reason);
  return value.trim();
};

interface Left {
  readonly kept: { readonly note?: Note };
  readonly record: JsonObject;
}
/** The note that goes with the end of somebody's work on a case, as far as the case still has a place for it. */
function noted({ notes }: CaseState, { note }: { readonly note?: Note }): Left {
  if (!note || notes.length < CASE_BOUNDS.notes) return { kept: note ? { note } : {}, record: { note: note?.text.length ?? 0 } };
  return { kept: {}, record: { note: 0, noteNotKept: true } };
}

class Desk implements CaseDesk {
  readonly #deps: DeskDeps;

  constructor(deps: DeskDeps) {
    this.#deps = deps;
  }

  look(scope: TenantScope, { words: forWords, ...job }: { readonly caseId: string; readonly at?: number; readonly words?: boolean }): Promise<'done' | 'nothing' | 'gone'> {
    return forWords ? wordCase(this.#deps, scope, job.caseId) : lookAt(this.#deps, scope, job);
  }

  async list(scope: TenantScope, { principal, ...options }: CaseListOptions & ByDesk): Promise<{ readonly items: readonly CaseView[]; readonly cursor?: string }> {
    const { rows, cursor } = await this.#deps.cases.store.rows(scope, caseQuery(options));
    return { items: rows.map((row) => rowView(row, principal.id)), ...(cursor === undefined ? {} : { cursor }) };
  }

  async get(scope: TenantScope, caseId: string, { principal }: ByDesk): Promise<CaseDetail> {
    const state = await this.#deps.cases.store.read(scope, caseId);
    if (!state) throw fail(ErrorCodes.NOT_FOUND, 'case_unknown');
    const { customerId } = state.opening;
    const runs = customerId === undefined || state.phase === 'closed' ? [] : await this.#deps.runs.openOf(scope, customerId).catch(() => []);
    return caseDetail(state, rowOf(state), principal.id, runs);
  }

  async #refused(scope: TenantScope, caseId: string, principal: Principal, act: string, reason: string): Promise<never> {
    await this.#deps.cases.audit(scope, caseId, 'runtime.case.refused', { act, reason }, staffOf(principal));
    throw fail(ErrorCodes.FORBIDDEN, reason);
  }

  /** `out`: something of it reaches the customer or begins with them. While everything is stopped, a case can only be put back or ended. */
  async #may(scope: TenantScope, caseId: string, principal: Principal, act: string, out: boolean): Promise<void> {
    const { cases, identity, switches } = this.#deps;
    await asStaff(identity, scope, principal, HANDLE, async () => void (await cases.audit(scope, caseId, 'runtime.case.refused', { act, reason: 'not_allowed' }, staffOf(principal))));
    if (out && (await switches.mode(scope).catch((): RuntimeMode => 'stopped')) === 'stopped') throw fail(ErrorCodes.UNAVAILABLE, 'stopped');
  }

  /** Changes a case that this person has. `change` is asked again when somebody else was quicker. */
  async #inMine(scope: TenantScope, caseId: string, principal: Principal, act: string, change: (state: CaseState) => Promise<readonly CaseEvent[] | undefined>): Promise<CaseState> {
    const { cases } = this.#deps;
    const state = await cases.change(scope, caseId, async (now) => {
      if (now.phase !== 'taken') throw fail(ErrorCodes.CONFLICT, now.phase === 'closed' ? 'case_ended' : 'case_not_taken');
      if (now.holder?.id !== principal.id) return this.#refused(scope, caseId, principal, act, 'case_not_yours');
      return change(now);
    });
    if (!state) throw fail(ErrorCodes.NOT_FOUND, 'case_unknown');
    // A channel that sends by itself does so now, and not when the case is next looked at.
    if (canSend(this.#deps, scope, state)) await cases.store.soon(scope, caseId).catch(() => undefined);
    return state;
  }

  async take(scope: TenantScope, caseId: string, { principal }: ByDesk): Promise<void> {
    await this.#may(scope, caseId, principal, 'take', true);
    const { cases } = this.#deps;
    const persons = personsOf(principal);
    const write = cases.recorder(scope, caseId, staffOf(principal));
    let held: number | undefined;
    const state = await cases.change(scope, caseId, async (now) => {
      if (now.phase === 'closed') throw fail(ErrorCodes.CONFLICT, 'case_ended');
      if (now.phase === 'taken') {
        if (now.holder?.id === principal.id) return undefined;
        throw fail(ErrorCodes.CONFLICT, 'case_taken');
      }
      if (persons.some((id) => now.opening.persons.includes(id))) return this.#refused(scope, caseId, principal, 'take', 'own_case');
      if ((held ??= await this.#held(scope, principal.id)) >= CASE_BOUNDS.held) throw fail(ErrorCodes.CONFLICT, 'case_too_many');
      const record = await write('runtime.case.taken', { queue: now.queue, persons });
      return [{ type: 'taken', data: { at: cases.at(), by: principal.id, persons, record } }];
    });
    if (!state) throw fail(ErrorCodes.NOT_FOUND, 'case_unknown');
    if (canSend(this.#deps, scope, state)) await cases.store.soon(scope, caseId).catch(() => undefined);
  }

  /** How many cases this person has. */
  async #held(scope: TenantScope, who: string): Promise<number> {
    let [count, cursor]: [number, string | undefined] = [0, undefined];
    do {
      const page: Awaited<ReturnType<CaseDesk['list']>> = await this.list(scope, { principal: { id: who } as Principal, state: 'taken', limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      count += page.items.filter(({ yours }) => yours).length;
      cursor = page.cursor;
    } while (cursor !== undefined);
    return count;
  }

  async still(scope: TenantScope, caseId: string, { principal }: ByDesk): Promise<void> {
    await this.#may(scope, caseId, principal, 'still', true);
    await this.#inMine(scope, caseId, principal, 'still', async () => [{ type: 'still', data: { at: this.#deps.cases.at() } }]);
  }

  #noteOf(principal: Principal, text: string | undefined): { readonly note?: Note } {
    if (text === undefined) return {};
    const kept = words(text, CASE_BOUNDS.noteChars, 'note_invalid');
    const secret = holdsSecret(kept);
    if (secret) throw fail(ErrorCodes.VALIDATION_FAILED, `note_has_${secret}`);
    return { note: { text: kept, at: this.#deps.cases.at(), by: principal.id } };
  }

  async note(scope: TenantScope, caseId: string, { principal, text }: ByDesk & { readonly text: string }): Promise<void> {
    await this.#may(scope, caseId, principal, 'note', true);
    const { note } = this.#noteOf(principal, text) as { readonly note: Note };
    const write = this.#deps.cases.recorder(scope, caseId, staffOf(principal));
    await this.#inMine(scope, caseId, principal, 'note', async (now) => {
      // Pressed twice. The same words later are another note.
      if (now.notes.some(({ by, text: there, at }) => by === note.by && there === note.text && Math.abs(Date.parse(note.at) - Date.parse(at)) < TWICE_MS)) return undefined;
      if (now.notes.length >= CASE_BOUNDS.notes) throw fail(ErrorCodes.CONFLICT, 'case_no_room');
      await write('runtime.case.note', { characters: note.text.length });
      return [{ type: 'note', data: note }];
    });
  }

  async suggest(scope: TenantScope, caseId: string, { principal }: ByDesk): Promise<readonly Suggestion[]> {
    await this.#may(scope, caseId, principal, 'suggest', true);
    const { options, switches } = this.#deps;
    // Whether they have the case is asked before anything is looked for.
    const state = await this.#inMine(scope, caseId, principal, 'suggest', async () => undefined);
    const found = await suggestionsFor(options.knowledge, scope, state, await switches.mode(scope));
    if (found.length > 0) await this.#inMine(scope, caseId, principal, 'suggest', async () => [{ type: 'suggested', data: { items: suggestedOf(found) } }]);
    return found;
  }

  async send(scope: TenantScope, caseId: string, { principal, text: given, key, belongs = false, suggestion }: SendInput): Promise<SendResult> {
    await this.#may(scope, caseId, principal, 'message', true);
    const text = words(given, CASE_BOUNDS.messageChars, 'message_invalid');
    if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{8,64}$/.test(key)) throw fail(ErrorCodes.VALIDATION_FAILED, 'key_invalid');
    const { cases } = this.#deps;
    let result: SendResult = { sent: true };
    const name = `w:${key}`;
    const write = cases.recorder(scope, caseId, staffOf(principal));
    await this.#inMine(scope, caseId, principal, 'message', async (now) => {
      result = { sent: true };
      const before = now.lines.find((line) => line.key === name);
      if (before && before.text !== text) throw fail(ErrorCodes.CONFLICT, 'key_used');
      if (before) return undefined;
      const offered = suggestion === undefined ? undefined : now.suggested?.find(({ id }) => id === suggestion);
      if (suggestion !== undefined && !offered) throw fail(ErrorCodes.CONFLICT, 'suggestion_unknown');
      const asOffered = offered?.digest === digestOfText(text);
      const { refused, unknown: others } = checkWords(text, now);
      // Everybody may read what was offered. As it stands, it says nothing of a person.
      const unknown = asOffered ? [] : others;
      const held = refused ? { why: refused } : unknown.length > 0 && !belongs ? { why: 'belongs_here' as const, kinds: unknown } : undefined;
      if (held) {
        result = { sent: false, ...held };
        await write('runtime.case.message.held', { ...held });
        return undefined;
      }
      if (!hasRoom(now, 'staff', text)) throw fail(ErrorCodes.CONFLICT, 'case_no_room');
      const found: JsonObject = unknown.length > 0 ? { belongs: [...unknown] } : {};
      const from: JsonObject = offered ? { suggestion: offered.id, changed: !asOffered } : {};
      const record = await write('runtime.case.message', { characters: text.length, signIn: now.level, ...found, ...from });
      return [{ type: 'line', data: { key: name, from: 'staff', text, at: cases.at(), level: now.level, by: principal.id, record } }];
    });
    return result;
  }

  async putBack(scope: TenantScope, caseId: string, { principal, queue, note: text }: ByDesk & { readonly queue?: string; readonly note?: string }): Promise<LeftWith> {
    await this.#may(scope, caseId, principal, 'put_back', false);
    const { cases } = this.#deps;
    const note = this.#noteOf(principal, text);
    const other = queue === undefined ? undefined : (await cases.settings(scope)).settings?.queues.find(({ name }) => name === queue);
    if (queue !== undefined && !other) throw fail(ErrorCodes.VALIDATION_FAILED, 'queue_unknown');
    const write = cases.recorder(scope, caseId, staffOf(principal));
    let left: Left = { kept: {}, record: {} };
    await this.#inMine(scope, caseId, principal, 'put_back', async (now) => {
      left = noted(now, note);
      const to = { queue: other?.name ?? now.queue, title: other?.title ?? now.title };
      const record = await write('runtime.case.released', { how: 'put_back', queue: to.queue, from: now.queue, ...left.record });
      return [{ type: 'released', data: { at: cases.at(), how: 'put_back', ...to, ...left.kept, record } }];
    });
    return { noteKept: left.record['noteNotKept'] !== true };
  }

  async end(scope: TenantScope, caseId: string, { principal, as, note: text }: ByDesk & { readonly as: 'solved' | 'to_assistant'; readonly note?: string }): Promise<LeftWith> {
    await this.#may(scope, caseId, principal, 'end', false);
    if (as !== 'solved' && as !== 'to_assistant') throw fail(ErrorCodes.VALIDATION_FAILED, 'end_unknown');
    const { cases } = this.#deps;
    const note = this.#noteOf(principal, text);
    const write = cases.recorder(scope, caseId, staffOf(principal));
    let left: Left = { kept: {}, record: {} };
    await this.#inMine(scope, caseId, principal, 'end', async (now) => {
      left = noted(now, note);
      const record = await write('runtime.case.closed', { end: as, was: now.phase, ...left.record });
      return [{ type: 'closed', data: { at: cases.at(), end: as, ...left.kept, record } }];
    });
    return { noteKept: left.record['noteNotKept'] !== true };
  }
}

export const createDesk = (deps: DeskDeps): CaseDesk => new Desk(deps);
