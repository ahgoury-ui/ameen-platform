/**
 * How a turn comes to its answer, and what it leaves the session: conducted from the message to
 * its end, given up after too many tries, or ended as failed with nothing at hand but its record.
 * Only a turn that was conducted to its end at its first try leaves a question open; every other
 * end leaves nothing open, in the session and at the action gateway.
 */
import { ErrorCodes, isPlatformError, type JsonObject, type ModelSession, type Tenant, type TenantScope, type TurnRequest } from '@ameen/kernel';
import { handedOver, type CaseOfTurn } from './cases/turn.js';
import { compose, draftOf } from './compose.js';
import { Halted, createContext, endingOf, fixedEnding, type Ending } from './context.js';
import { CASE_STEPS, brokenParts, closeAtGateway, unseenParts, withoutUnseen } from './ending.js';
import { readBack } from './heard.js';
import type { Findings } from './intake.js';
import { TurnLost, type Journal } from './journal.js';
import { say } from './messages.js';
import { inConversation, opensConversation } from './conversation.js';
import { loadPackView } from './pack-view.js';
import { closed, openedFor, sealed } from './question.js';
import { RunsOfTurn } from './runs/news.js';
import type { RunStore } from './runs/store.js';
import type { SessionRecord, SessionStore } from './session.js';
import { suggestionAfter } from './signals.js';
import type { Switches } from './switches.js';
import { conduct } from './turn.js';
import type { Dialogue, Part, Pending, RuntimeLimits, RuntimeMode, RuntimeOptions, TurnContext } from './types.js';
import type { TurnWatch } from './watching.js';

/** One turn that a node has taken: what it was received with, and the session as it was taken. */
export interface Work {
  readonly scope: TenantScope;
  readonly tenant: Tenant;
  readonly session: SessionStore;
  readonly record: SessionRecord;
  /** As the way in left it. */
  readonly request: TurnRequest;
  readonly findings: Findings;
  readonly turnId: string;
  readonly startedAt: number;
  /** From the `ErasurePort`, taken when the turn began. */
  readonly stamp?: string;
  /** The last turn of the session that had ended the ordinary way when the message arrived. */
  readonly sawLast?: string;
  /** The way to people, for a tenant that named queues or did so once. */
  readonly cases?: CaseOfTurn;
  /** Where the end of the turn is noted for telemetry. */
  readonly watch: TurnWatch;
}

/** The conversation of a turn by its key, which is a digest, and its beginning, when that is known. */
export const sessionOf = ({ session, record }: Pick<Work, 'session' | 'record'>): { readonly session?: ModelSession } => (record.startedAt === undefined ? {} : { session: { key: session.key, startedAt: record.startedAt } });

export interface Outcome {
  readonly ending: Ending;
  readonly dialogue: Dialogue;
  /** The turn went from its message to its end at its first try: its reply is the one a question of the session is open by. */
  readonly ordinary: boolean;
  /** What is said in place of `ending` should its reply never reach the customer: the same, with nothing left open. Only when the turn leaves a question. */
  readonly unseen?: Ending;
  /** The runs of the customer, when the turn had them at hand. */
  readonly runs?: RunsOfTurn;
  /** The assistant said nothing in it: the message was a person's to answer, or the customer left the case. */
  readonly aside?: true;
  /** It began a conversation, at this time. */
  readonly began?: number;
  /** What the gateway answered in it. */
  readonly told?: readonly Part[];
}

/** What the count of a tenant's use reads beside the status. The kind of the channel and nothing of the caller. */
const countingOf = (request: TurnRequest, { resumed }: Journal): JsonObject => ({ channel: request.channel.kind, ...(resumed > 0 ? { resumed } : {}) });

export interface EndsDeps {
  readonly options: RuntimeOptions;
  readonly limits: RuntimeLimits;
  readonly now: () => number;
  readonly switches: Switches;
  readonly runs: RunStore;
}

/** A no to the gateway that is sent for tidiness: when it cannot be sent, the confirmation runs out by itself, and nothing in the session can answer it. */
async function quietly(closing: Promise<void>): Promise<void> {
  await closing.catch(() => undefined);
}

export class Ends {
  readonly #deps: EndsDeps;

  constructor(deps: EndsDeps) {
    this.#deps = deps;
  }

  async #note(work: Work, reason: string): Promise<void> {
    const { scope, turnId } = work;
    await this.#deps.options.ledger.append(scope, { type: 'runtime.turn.failed', actor: { kind: 'system', id: 'agent-runtime' }, subject: `turn:${turnId}`, data: { requestId: turnId, reason, startedAt: new Date(work.startedAt).toISOString() }, occurredAt: new Date(this.#deps.now()).toISOString() });
  }

  /**
   * Written before anything of a turn whose server stopped is gone on with. Its customer waited
   * because of us: whoever counts takes the turn off, also when its end is on record already.
   */
  async tookUp(scope: TenantScope, turnId: string, startedAt: number): Promise<void> {
    await this.#deps.options.ledger.append(scope, { type: 'runtime.turn.resumed', actor: { kind: 'system', id: 'agent-runtime' }, subject: `turn:${turnId}`, data: { requestId: turnId, startedAt: new Date(startedAt).toISOString() }, occurredAt: new Date(this.#deps.now()).toISOString() });
  }

  /** The end of a turn of which nothing is at hand but its record. It says that nothing changed only when no write was ever started. */
  failed(work: Work, journal: Journal): Ending {
    const wrote = journal.steps().some(({ kind }) => kind === 'action.write' || kind === 'action.confirm' || CASE_STEPS.includes(kind)) || journal.answers('run').some((answer) => (answer as { wrote?: unknown } | undefined)?.wrote !== false);
    const { request } = work;
    return fixedEnding(request, work.turnId, request.locale, work.startedAt, this.#deps.now(), {
      status: 'failed', text: say(wrote ? 'interruptedUnknown' : 'interrupted', request.locale), code: wrote ? ErrorCodes.OUTCOME_UNKNOWN : ErrorCodes.UNAVAILABLE, resumed: journal.resumed,
    });
  }

  /** A turn that was taken up too often is ended, and that is written down. Nothing stays open after it. */
  async givenUp(work: Work, journal: Journal): Promise<Outcome> {
    await this.#note(work, 'resumes');
    await this.close(work, journal, work.record.dialogue.pending);
    return { ending: this.failed(work, journal), dialogue: closed(work.record.dialogue), ordinary: false };
  }

  /** Closes at the gateway a confirmation the session held, for a turn that has no other use for a context. Nothing depends on it. */
  async close(work: Work, journal: Journal, pending: Pending | undefined): Promise<void> {
    if (pending) await quietly(this.context(work, journal).then((ctx) => closeAtGateway(ctx, pending)));
  }

  /** The turn, from the message to its answer. However it ends, what the gateway did in it is in the answer. */
  async conducted(work: Work, journal: Journal): Promise<Outcome> {
    const { request, turnId, record } = work;
    const again = journal.resumed > 0;
    const counting = countingOf(request, journal);
    const firstOfSession = record.turns === 0;
    const expiresAt = work.startedAt + this.#deps.limits.dialogueMs;
    let ctx: TurnContext | undefined;
    try {
      ctx = await this.context(work, journal);
      const { parts: made, text, aside } = await conduct(ctx);
      if (aside) return await this.#aside(ctx, made, expiresAt);
      const parts = await handedOver(ctx, made);
      const extra = await suggestionAfter(ctx, parts);
      const said = extra ? [...parts, extra] : parts;
      // A turn that is taken up again leaves nothing open: the customer has not seen its questions.
      const all = again ? await withoutUnseen(ctx, said) : said;
      if ((await ctx.modeNow()) === 'stopped') throw new Halted();
      const ending = readBack(ctx, all, endingOf(ctx, all, await compose(ctx, all, text), firstOfSession));
      if (ending.response.disclosure?.show) await ctx.audit('runtime.disclosure.shown', `session:${ctx.sessionName}`, { requestId: turnId, version: ending.response.disclosure.version, locale: ending.response.disclosure.locale });
      const opens = !again && opensConversation(record, work.startedAt, ending.response.status);
      await ctx.audit('runtime.turn.completed', `turn:${turnId}`, { requestId: turnId, sessionId: ctx.sessionName, status: ending.response.status, strategy: ending.trace.strategy, strategyLevel: ending.trace.strategyLevel, grounding: ending.trace.grounding, receipts: [...ending.response.receiptIds], ...counting, ...(opens ? { opens } : {}) });
      const runs = { ...(opens ? { began: work.startedAt } : {}), told: ctx.told, ...(ctx.runs ? { runs: ctx.runs } : {}) };
      if (again) return { ending, dialogue: { ...closed(ctx.dialogue), expiresAt }, ordinary: false, ...runs };
      const dialogue = { ...sealed(ctx.dialogue, turnId, this.#deps.now()), expiresAt };
      if (!dialogue.question) return { ending, dialogue, ordinary: true, ...runs };
      const unseen = unseenParts(ctx, all);
      return { ending, dialogue, ordinary: true, ...runs, unseen: endingOf(ctx, unseen, draftOf(ctx, unseen), firstOfSession) };
    } catch (error) {
      if (error instanceof TurnLost) throw error;
      const halted = error instanceof Halted;
      await this.#note(work, halted ? 'stopped' : isPlatformError(error) ? error.code : 'internal');
      if (!ctx) return { ending: halted ? fixedEnding(request, turnId, request.locale, work.startedAt, this.#deps.now(), { status: 'refused', text: say('stopped', request.locale), code: ErrorCodes.UNAVAILABLE, guard: 'stopped', resumed: journal.resumed }) : this.failed(work, journal), dialogue: closed(record.dialogue), ordinary: false };
      await quietly(closeAtGateway(ctx, ctx.dialogue.pending));
      // No model words this: it is built from what the gateway answered.
      const parts = brokenParts(ctx, halted ? 'stopped' : 'failed');
      if (halted) ctx.guard = 'stopped';
      ctx.grounding = parts.some((part) => part.result !== undefined) ? 'template' : 'static';
      return { ending: endingOf(ctx, parts, draftOf(ctx, parts), firstOfSession), dialogue: closed(ctx.dialogue), ordinary: false, told: ctx.told };
    }
  }

  /** The end of a turn that was not the assistant's to answer: no notice of what it is, nothing suggested, nothing left open. What it did is done, so no switch takes it back. */
  async #aside(ctx: TurnContext, parts: readonly Part[], expiresAt: number): Promise<Outcome> {
    const { response, trace } = endingOf(ctx, parts, parts.map(({ text }) => text).filter((text) => text !== '').join(' '), false);
    const { disclosure: _none, ...rest } = response;
    await ctx.audit('runtime.turn.completed', `turn:${ctx.turnId}`, { requestId: ctx.turnId, sessionId: ctx.sessionName, status: rest.status, strategy: trace.strategy, strategyLevel: trace.strategyLevel, grounding: trace.grounding, receipts: [], ...countingOf(ctx.request, ctx.journal), aside: true });
    return { ending: { response: rest, trace: { ...trace, routes: [] } }, dialogue: { ...ctx.dialogue, expiresAt }, ordinary: ctx.journal.resumed === 0, aside: true };
  }

  async context(work: Work, journal: Journal): Promise<TurnContext> {
    const { scope, tenant, request, turnId, startedAt, record, findings, sawLast, stamp } = work;
    const { options, limits, now, switches } = this.#deps;
    const mode = await switches.mode(scope).catch((): RuntimeMode => 'stopped');
    // A turn that is taken up again while everything is stopped still says what it did: its record is read, and its first new step stops it.
    if (mode === 'stopped' && journal.resumed === 0) throw new Halted();
    const view = await loadPackView(options.packs, scope);
    // Without the customer's name it cannot be kept from a model: then no model is called.
    let noModel = false;
    const name = request.customer.id === undefined ? undefined : await options.customerName?.(scope, request).catch(() => ((noModel = true), undefined));
    // What the session holds open counts only when the last turn that ended the ordinary way showed it.
    const { runs: store } = this.#deps;
    // Only what is known is told: when the runs cannot be read, they are told of in a later turn.
    const runs = request.customer.id === undefined ? undefined : new RunsOfTurn(store, await store.openOf(scope, request.customer.id).catch(() => []), request.customer.authLevel);
    const { dialogue: open, orphan } = openedFor(record, startedAt);
    // The question of a run is not shown again to whoever is signed in at a lower level than its customer was.
    const hidden = open.asking !== undefined && runs?.hides(open.asking.run) === true;
    if (runs && (hidden || sawLast === undefined)) runs.mention = true;
    const dialogue = hidden ? closed(open) : open;
    const ctx = createContext({ options, limits, scope, tenant, request, turnId, journal, view, mode: mode === 'stopped' ? 'safe' : mode, startedAt, dialogue, switches, now, findings, noModel, conversing: inConversation(record, startedAt), ...(stamp === undefined ? {} : { stamp }), ...sessionOf(work), ...(runs ? { runs } : {}), ...(work.cases ? { cases: work.cases } : {}), ...(name ? { customerName: name } : {}), ...(sawLast === undefined ? {} : { sawLast }) });
    if (orphan) await quietly(closeAtGateway(ctx, orphan));
    return ctx;
  }
}
