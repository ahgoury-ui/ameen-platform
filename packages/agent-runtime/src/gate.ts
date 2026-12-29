/**
 * The one way out. Every request to the action gateway, every answer to a confirmation and every
 * question about what became of a request is made by a function of this file; a call to a model
 * or to the tenant's knowledge is made where it is needed, after it asked here. Each first passes
 * `permit`: the mode and the ceiling as they are at that moment, the time the turn has left, and
 * for a write and for a yes the customer's assent, which only the customer in person gives. No
 * other file reaches the gateway, and whoever speaks in the turn is the actor the gateway is told.
 *
 * A turn that is taken up again finds out and does not act: it sends no write and no yes. For a
 * step it had started it asks the gateway what became of the key, which starts nothing.
 */
import {
  AUTONOMY_LEVELS, ErrorCodes, autonomyAllows, isPlatformError, mayInvoke, publicMessageFor, withTenant,
  type ActionDef, type ActionLookup, type ActionOutcome, type ActorRef, type AutonomyLevel, type ErrorCode, type JsonObject, type JsonValue, type PublicError,
} from '@ameen/kernel';
import type { StepInfo } from './journal.js';
import type { Chooser, RuntimeMode, TurnContext } from './types.js';

/** The turn was stopped by the kill switch while it ran. */
export class Halted extends Error {
  constructor() {
    super('the assistant was stopped');
    this.name = 'Halted';
  }
}

/** Why the gate did not let something through. */
export type Held = 'mode' | 'ceiling' | 'assent' | 'model' | 'timeout';

/** What the gateway answered, or why nothing can be said about it. */
export type Answered =
  | ActionOutcome
  /** Nothing was carried out and nothing will be. */
  | { readonly status: 'interrupted' }
  /** It is not known whether it was carried out. */
  | { readonly status: 'unknown' }
  | { readonly status: 'held'; readonly reason: Held }
  | { readonly status: 'error'; readonly error: PublicError };

/** A request that is ready to be made. */
export interface Outgoing {
  readonly action: ActionDef;
  readonly args: JsonObject;
  readonly level: AutonomyLevel;
  readonly agentId: string;
  /** The customer said yes to exactly this, after it was shown: `question.ts` decided that. */
  readonly assented?: boolean;
  readonly chosenBy: Chooser;
}

/** A confirmation of the gateway that waits for its answer. */
export interface Waiting {
  readonly token: string;
  readonly key?: string;
  readonly action: ActionDef;
  readonly level: AutonomyLevel;
  readonly chosenBy: Chooser;
}

interface Plain {
  readonly kind: 'model' | 'decline' | 'lookup' | 'knowledge';
}
interface OnAction {
  readonly kind: 'read' | 'write' | 'accept';
  readonly action: ActionDef;
  readonly level: AutonomyLevel;
  readonly assented?: boolean;
  readonly chosenBy: Chooser;
}
type Op = Plain | OnAction;

const publicError = (code: ErrorCode): PublicError => ({ code, message: publicMessageFor(code), retryable: false });
const errorOf = (error: unknown): PublicError => (isPlatformError(error) ? error.toPublic() : publicError(ErrorCodes.INTERNAL));
const conflicted = (answer: Answered): boolean => (answer.status === 'failed' || answer.status === 'error') && answer.error.code === ErrorCodes.CONFLICT;

/** A write the gateway never carries out on a request: it asks the customer first, whatever policy says. Its question is the customer's assent. */
export const alwaysAsked = (action: ActionDef): boolean => action.access === 'write' && (action.confirmation === 'always' || action.riskTier === 'high' || action.riskTier === 'critical');

/** Whether the one who speaks in this turn is the customer of the session, and no one for them: no member of staff, no agent, no service. */
export function customerInPerson(ctx: TurnContext): boolean {
  const { customer, actor } = ctx.request;
  return customer.id !== undefined && (actor === undefined || (actor.kind === 'customer' && actor.id === customer.id && actor.onBehalfOf === undefined));
}

/** The ceiling in force for a mode: safe mode allows what needs no model and changes nothing. */
const ceilingIn = (ctx: TurnContext, mode: RuntimeMode): AutonomyLevel => (mode === 'safe' || ctx.mode === 'safe' ? AUTONOMY_LEVELS[0] : ctx.ceiling);

/** Whether a change may be sent as far as who chose it goes: rules may, the customer may, and a model only while it has its pass. Where it is not known who did, it may not. */
async function mayHaveChosen(ctx: TurnContext, chosenBy: Chooser | undefined, action: ActionDef): Promise<boolean> {
  if (chosenBy?.by === 'rules' || chosenBy?.by === 'customer') return true;
  if (chosenBy?.pass === undefined) return false;
  return (ctx.options.proposals?.holds(ctx.scope, ctx.tenant, chosenBy.pass, action) ?? Promise.resolve(false)).catch(() => false);
}

/**
 * Whether something may happen now. Throws `Halted` when the tenant or the platform is stopped.
 * A no to a confirmation, a look at what became of a request and a look into the tenant's
 * knowledge change nothing and need no model: they pass in every mode but `stopped`.
 */
export async function permit(ctx: TurnContext, op: Op): Promise<Held | undefined> {
  const mode = await ctx.modeNow();
  if (mode === 'stopped') throw new Halted();
  if (ctx.now() - ctx.attemptAt > ctx.limits.turnTimeoutMs) return 'timeout';
  const safe = mode === 'safe' || ctx.mode === 'safe';
  const ceiling = ceilingIn(ctx, mode);
  if (!('action' in op)) {
    if (op.kind !== 'model') return undefined;
    return safe ? 'mode' : ctx.noModel || !ctx.options.model || !autonomyAllows(ceiling, 'L1') ? 'ceiling' : undefined;
  }
  const agent = ctx.view.home(op.action.id)?.agent;
  // `L4` needs a mandate, and none is checked here.
  if (!agent || op.level === AUTONOMY_LEVELS[4] || !mayInvoke(op.level, { tenantCeiling: ceiling, agentCeiling: agent.ceiling, action: op.action })) return safe ? 'mode' : 'ceiling';
  if (op.kind === 'write' && op.assented !== true && !alwaysAsked(op.action)) return 'assent';
  // A yes counts only from the customer in person, on whatever path it came.
  if ((op.kind === 'accept' || (op.kind === 'write' && op.assented === true)) && !customerInPerson(ctx)) return 'assent';
  // What a model proposed is sent only while that model still has its pass, whoever said yes to it.
  if (op.kind !== 'read' && !(await mayHaveChosen(ctx, op.chosenBy, op.action))) return 'model';
  return undefined;
}

const heldAs = (reason: Held): Answered => (reason === 'timeout' ? { status: 'error', error: publicError(ErrorCodes.TIMEOUT) } : { status: 'held', reason });

/** Who asks: the agent, for the customer; or whoever speaks for the customer in this turn. */
function actorOf(ctx: TurnContext, agentId: string): ActorRef {
  if (ctx.request.actor) return ctx.request.actor;
  const { id } = ctx.request.customer;
  return { kind: 'agent', id: agentId, ...(id === undefined ? {} : { onBehalfOf: { kind: 'customer', id } }) };
}

async function send(ctx: TurnContext, out: Outgoing, key: string): Promise<Answered> {
  const { request } = ctx;
  try {
    return await withTenant(ctx.tenant, () => ctx.options.actions.request(ctx.scope, {
      actionId: out.action.id, args: out.args, actor: actorOf(ctx, out.agentId), customer: request.customer, ...(request.principal ? { principal: request.principal } : {}),
      channel: request.channel, sessionId: request.sessionId, turnId: ctx.turnId, strategyLevel: out.level, idempotencyKey: key, ...(ctx.erasureStamp === undefined ? {} : { erasureStamp: ctx.erasureStamp }),
    }));
  } catch (error) {
    // A write that ended without an answer may have been carried out.
    return out.action.access === 'write' ? { status: 'unknown' } : { status: 'error', error: errorOf(error) };
  }
}

async function lookup(ctx: TurnContext, key: string): Promise<ActionLookup | undefined> {
  try {
    if (await permit(ctx, { kind: 'lookup' })) return undefined;
    return await withTenant(ctx.tenant, () => ctx.options.actions.lookup(ctx.scope, { idempotencyKey: key }));
  } catch (error) {
    if (error instanceof Halted) throw error;
    return undefined;
  }
}

/** What became of a write that was started before the turn was interrupted. Nothing is sent to find out. */
async function whatBecame(ctx: TurnContext, action: ActionDef, key: string): Promise<Answered> {
  const found = await lookup(ctx, key);
  switch (found?.state) {
    // Asked about, and never answered: the customer did not see the question, so it is not left open.
    case 'settled': return found.outcome.status === 'confirmation_required' ? { status: 'interrupted' } : found.outcome;
    case 'awaiting_confirmation': return { status: 'interrupted' };
    // The gateway had it and had not started it. Only a write it always asks about first is sure not to be started after all.
    case 'received': return alwaysAsked(action) ? { status: 'interrupted' } : { status: 'unknown' };
    // The gateway keeps its records longer than this: no record means it never arrived.
    case 'none': return ctx.now() - ctx.startedAt <= ctx.limits.lookupMs ? { status: 'interrupted' } : { status: 'unknown' };
    default: return { status: 'unknown' };
  }
}

/**
 * One request to the action gateway, as a step of the turn's record. A read that was interrupted
 * is asked again under the same key, and under another when the gateway cannot give the first
 * answer and the read is safe to repeat. A write is sent once, by the turn's first try only.
 */
export function requesting(ctx: TurnContext, out: Outgoing): (info: StepInfo) => Promise<JsonValue> {
  const run = async (info: StepInfo): Promise<Answered> => {
    const write = out.action.access === 'write';
    const held = await permit(ctx, { kind: write ? 'write' : 'read', action: out.action, level: out.level, ...(out.assented ? { assented: true } : {}), chosenBy: out.chosenBy });
    if (held) return heldAs(held);
    if (write && ctx.journal.resumed > 0) return info.interrupted ? whatBecame(ctx, out.action, `turn:${info.key}`) : { status: 'interrupted' };
    const answer = await send(ctx, out, `turn:${info.key}`);
    if (write || !info.interrupted || !conflicted(answer) || !out.action.idempotent) return answer;
    return send(ctx, out, `turn:${info.key}:again${ctx.journal.resumed}`);
  };
  return (info) => run(info) as Promise<JsonValue>;
}

/** Who answers a confirmation: whoever speaks in this turn. Without an actor on the request that is the customer. Nobody is ever named in another's place. */
function answererOf(ctx: TurnContext): ActorRef {
  return ctx.request.actor ?? { kind: 'customer', id: ctx.request.customer.id ?? '' };
}

async function submit(ctx: TurnContext, waiting: Waiting, accepted: boolean): Promise<Answered> {
  const { request } = ctx;
  try {
    return await withTenant(ctx.tenant, () => ctx.options.actions.confirm(ctx.scope, {
      token: waiting.token, accepted, actor: answererOf(ctx), customer: request.customer, ...(request.principal ? { principal: request.principal } : {}), sessionId: request.sessionId, turnId: ctx.turnId,
    }));
  } catch (error) {
    return accepted ? { status: 'unknown' } : { status: 'error', error: errorOf(error) };
  }
}

/** A no, sent so that nothing can come of the confirmation any more. `true` when the gateway took it as the answer. */
async function withdraw(ctx: TurnContext, waiting: Waiting): Promise<Answered> {
  if (await permit(ctx, { kind: 'decline' })) return { status: 'unknown' };
  return submit(ctx, waiting, false);
}

/** What became of a yes that was started before the turn was interrupted. The yes is not sent again. */
async function afterYes(ctx: TurnContext, waiting: Waiting): Promise<Answered> {
  const found = waiting.key === undefined ? undefined : await lookup(ctx, waiting.key);
  if (found?.state === 'settled') return found.outcome;
  if (found?.state !== 'awaiting_confirmation') return { status: 'unknown' };
  // The yes did not take effect. The confirmation is closed, so that it cannot take effect later; what the gateway says to that is the truth.
  const closed = await withdraw(ctx, waiting);
  return closed.status === 'declined' ? { status: 'interrupted' } : closed.status === 'executed' ? closed : { status: 'unknown' };
}

/**
 * The customer's answer to a confirmation of the gateway, as a step of the turn's record. A yes is
 * sent by the turn's first try only, and only while the mode and the ceiling allow the action.
 */
export function answering(ctx: TurnContext, waiting: Waiting, accepted: boolean): (info: StepInfo) => Promise<JsonValue> {
  const run = async (info: StepInfo): Promise<Answered> => {
    if (!accepted) {
      const held = await permit(ctx, { kind: 'decline' });
      return held ? heldAs(held) : submit(ctx, waiting, false);
    }
    const held = await permit(ctx, { kind: 'accept', action: waiting.action, level: waiting.level, chosenBy: waiting.chosenBy });
    if (held) return heldAs(held);
    if (ctx.journal.resumed === 0) return submit(ctx, waiting, true);
    if (info.interrupted) return afterYes(ctx, waiting);
    await withdraw(ctx, waiting);
    return { status: 'interrupted' };
  };
  return (info) => run(info) as Promise<JsonValue>;
}

/**
 * Closes a confirmation of the gateway that the customer never saw. Nothing is told: there is
 * nothing to tell. It is no step of the record: a no that is sent twice changes nothing.
 */
export async function closing(ctx: TurnContext, waiting: Waiting): Promise<void> {
  await withdraw(ctx, waiting);
}
