/**
 * Where a conversation and a run meet. A workflow that is asked for begins a run; what the
 * customer answers to its question goes to the run; and what a run has to say or to ask is put
 * into the answer. The question is kept with the session, like every other, and the run knows
 * nothing of the session. A turn that is taken up again steps no run: it says where it stands, and
 * the job goes on with it. Decision 0122.
 */
import { ErrorCodes, cryptoRegistry, publicMessageFor, type ActionDef, type JsonObject, type JsonValue, type SlotDef } from '@ameen/kernel';
import { allowedAt, basePart, consentTo, optionsFor, partOf, refuse, replaceTold, showYes, wrongMoney, type Intent } from '../act.js';
import { personsIn } from '../cases/turn.js';
import { continueFilling, routeOfAction, type Said as Sent } from '../dialogue.js';
import { answerForRun, customerInPerson } from '../gate.js';
import { say, type MessageId } from '../messages.js';
import type { ToolView } from '../pack-view.js';
import { answered, ask, worded, type Verdict } from '../question.js';
import { questionFor, uiOfQuestion } from '../render.js';
import { fromHints } from '../slots.js';
import { localized } from '../text.js';
import { BY_RULES, type Filling, type Part, type RunAsking, type TurnContext } from '../types.js';
import type { Said } from './moves.js';
import type { RunsOfTurn } from './news.js';
import { RunLost, type Held, type RunStore } from './store.js';
import { BOUNDS, type FlowView, type RunRecord, type StepView } from './types.js';
import { argumentsOf, fitsRun, lasts, stepOf, underWay } from './values.js';
import { Walk, type Answer, type GatewayAsks } from './walk.js';

const RULE = 'workflow:';

/** What became of a run in this turn. `record`: as the turn left it, or as it stands. */
interface Met {
  /** `standing`: this turn may not step it. `busy`: another does. `gone`: there is none, or it waits for something else than what was answered. */
  readonly state: 'stepped' | 'standing' | 'busy' | 'gone';
  readonly lines: readonly Said[];
  readonly record?: RunRecord;
  readonly asks?: GatewayAsks;
}

/** A run this turn holds, and what the customer answered. */
interface Taken {
  readonly held: Held;
  readonly answer?: Answer;
  readonly yes?: string;
}
type Refused = 'busy' | 'gone';

const storeOf = (ctx: TurnContext): RunStore => {
  if (!ctx.runs) throw new Error('the runtime has no store of runs');
  return ctx.runs.store;
};
const text = (ctx: TurnContext, intent: Intent, line: string, fields: Partial<Part> = {}): Part => {
  // A fixed sentence of a signed pack or of the engine, said as it stands.
  ctx.fixed.add(line);
  return basePart(intent, { outcome: 'answered', status: 'answered', text: line, ...fields });
};
const fixed = (ctx: TurnContext, intent: Intent, id: MessageId, fields: Partial<Part> = {}): Part => text(ctx, intent, say(id, ctx.locale), fields);

/** Takes a run and brings it on as far as it goes with the customer there, as one step of the turn's record. `idOf`: which run it is, by the key of the step. */
async function stepped(ctx: TurnContext, idOf: (key: string) => string, take: (walkOf: (taken: Taken) => Walk, key: string) => Promise<Walk | Refused>): Promise<Met> {
  const runs = storeOf(ctx);
  const crypto = ctx.options.crypto ?? cryptoRegistry;
  let own: Pick<Met, 'record' | 'asks'> = {};
  let walk: Walk | undefined;
  const result = await ctx.journal.step('run', async ({ key, interrupted }) => {
    // What the try before this one sent is not on record where that one was cut off.
    if (ctx.journal.resumed > 0) return { state: 'standing', id: idOf(key), lines: [], wrote: interrupted };
    try {
      const met = await take(({ held, answer, yes }) => (walk = new Walk({ caller: ctx, runs, crypto, here: true, ...(ctx.cases ? { handOn: (asked) => (ctx.cases as NonNullable<TurnContext['cases']>).handOn(asked, ctx.locale) } : {}), ...(yes === undefined ? {} : { yes }) }, held, answer)), key);
      if (typeof met === 'string') return { state: met, lines: [], wrote: false };
      walk = met;
      await walk.go();
      own = { record: walk.record, ...(walk.asks ? { asks: walk.asks } : {}) };
      return { state: 'stepped', run: walk.record.id, lines: walk.said as unknown as JsonValue, wrote: walk.wrote } as JsonObject;
    } catch (error) {
      if (error instanceof RunLost) return { state: 'busy', lines: [], wrote: walk?.wrote ?? false };
      throw error;
    } finally {
      if (walk?.wrote && ctx.runs) ctx.runs.wrote = true;
    }
  }) as unknown as Met & { readonly run?: string; readonly id?: string };
  if (result.run !== undefined) ctx.runs?.tell(result.run, result.lines.map((line) => line.text));
  const standing = result.id === undefined ? undefined : (await runs.read(ctx.scope, result.id))?.record;
  return { state: result.state, lines: result.lines, ...(standing ? { record: standing } : {}), ...own };
}

/** Takes a run that is there and waits as it did when its question was asked. */
async function held(ctx: TurnContext, id: string, still: (record: RunRecord) => boolean): Promise<Held | Refused> {
  const runs = storeOf(ctx);
  const seen = await runs.read(ctx.scope, id);
  if (!seen || !still(seen.record)) return 'gone';
  return (await runs.take(ctx.scope, seen)) ?? 'busy';
}

/** The workflow a message asks for, when a run of it may begin: for a customer who is known and there themselves, in the normal mode. Otherwise a workflow is a route to its first action, as it is for everybody else. */
export function flowOf(ctx: TurnContext, { route }: Intent): FlowView | undefined {
  const { ruleId, decidedBy, action, tentative } = route;
  if (!ctx.runs || ctx.mode !== 'normal' || decidedBy !== 'rule' || !ruleId?.startsWith(RULE) || tentative || !customerInPerson(ctx)) return undefined;
  if (!action || !allowedAt(ctx, action, action.minStrategyLevel)) return undefined;
  const id = ruleId.slice(RULE.length, ruleId.lastIndexOf(':'));
  // Two packs of a tenant may have a workflow of the same name. No two have the same action, and it is the first action the rule was made from.
  return ctx.view.flows.find((flow) => flow.id === id && flow.steps.find(({ kind }) => kind === 'action')?.action === action.id);
}

/** The slots of an ask step, in the place of those of the later action that reads them: its hints, its choices and its currency are those of the values asked for. */
interface Subject {
  readonly action: ActionDef;
  readonly tool: ToolView | undefined;
}
function subjectOf(ctx: TurnContext, flow: FlowView, step: StepView): Subject | undefined {
  const reads = (one: StepView): [string, string][] => Object.entries(one.arguments ?? {}).flatMap(([name, { from }]) => (from?.startsWith(`/${step.id}/`) ? [[name, from.slice(step.id.length + 2)] as [string, string]] : []));
  const reader = flow.steps.find((one) => one.action !== undefined && reads(one).length > 0 && ctx.view.actions.has(one.action)) ?? flow.steps.find((one) => one.action !== undefined && ctx.view.actions.has(one.action));
  const action = ctx.view.actions.get(reader?.action ?? '');
  if (!reader || !action) return undefined;
  const tool = ctx.view.tools.get(action.id);
  const slotHints = Object.fromEntries(reads(reader).flatMap(([name, slot]) => (tool?.slotHints[name] ? [[slot, tool.slotHints[name]]] : [])));
  return { action: { ...action, slots: step.slots ?? [] }, tool: tool && { ...tool, slotHints } };
}

/** What the customer is asked now, as the question the session has open. */
async function questionOf(ctx: TurnContext, intent: Intent, record: RunRecord, asks?: GatewayAsks, before?: Filling, bad?: string): Promise<Part[]> {
  const { flow, wait, sending } = record;
  if (wait?.for !== 'customer') return [];
  const here = stepOf(flow, record.at);
  if (wait.what === 'value') {
    const subject = here && subjectOf(ctx, flow, here);
    const slot = here?.slots?.find(({ name }) => name === wait.slot);
    return subject && slot ? [await askValue(ctx, intent, record, subject, slot, before, bad)] : [];
  }
  const covered = wait.what === 'assent' ? stepOf(flow, wait.covers ?? '') : undefined;
  const action = ctx.view.actions.get(covered?.action ?? sending?.action ?? '');
  if (!action) return [];
  const route = routeOfAction(ctx, action, intent.route.decidedBy, intent.route.ruleId);
  const about = { run: record.id, step: record.at, action: action.id };
  if (covered) {
    const args = argumentsOf(flow, covered, action, record.values);
    const question = ask(ctx, 'step', action.id, args, { asking: { ...about, what: 'assent', args, ...(wait.digest === undefined ? {} : { digest: wait.digest }) } });
    return [showYes(ctx, { ...intent, route }, action, args, question, { level: action.minStrategyLevel })];
  }
  if (!asks || !sending) return [];
  ctx.tokens.push(asks.confirmation.token);
  const question = ask(ctx, 'step', action.id, sending.args, { asking: { ...about, what: 'confirm', args: sending.args, token: asks.confirmation.token, key: asks.key } });
  return [showYes(ctx, { ...intent, route }, action, sending.args, question, { level: action.minStrategyLevel, receiptIds: [asks.receiptId], confirmation: asks.confirmation })];
}

async function askValue(ctx: TurnContext, intent: Intent, record: RunRecord, { action, tool }: Subject, slot: SlotDef, before: Filling | undefined, bad: string | undefined): Promise<Part> {
  const route = routeOfAction(ctx, action, intent.route.decidedBy, intent.route.ruleId);
  const found = await optionsFor(ctx, { ...intent, route }, tool?.slotHints[slot.name]?.options);
  const options = found.length > 0 ? found : slot.type === 'enum' ? [...(slot.values ?? [])] : [];
  const filling: Filling = {
    action: action.id, slots: (record.values[record.at] ?? {}) as Filling['slots'], asked: slot.name, ...(options.length > 0 ? { options } : {}), ...(before?.chosen ? { chosen: before.chosen } : {}), ...(before?.last ? { last: before.last } : {}),
    decidedBy: route.decidedBy, chosenBy: BY_RULES, ...(route.ruleId ? { ruleId: route.ruleId } : {}),
  };
  ask(ctx, 'step', action.id, slot.name, { asking: { run: record.id, step: record.at, action: action.id, what: 'value', filling } });
  const question = questionFor(slot, ctx.locale);
  ctx.fixed.add(question);
  const first = bad ?? wrongMoney(ctx, action, slot, intent.text);
  return basePart({ ...intent, route }, { outcome: 'asked', status: 'needs_input', text: `${first === undefined ? '' : `${first} `}${worded(ctx, question)}`, ui: [uiOfQuestion(action, slot, options, ctx.locale)], askedSlot: slot.name });
}

/** What a run had to say, as parts of the answer. What the gateway answered is shown as after any other request. */
async function linesOf(ctx: TurnContext, intent: Intent, lines: readonly Said[]): Promise<Part[]> {
  const parts: Part[] = [];
  for (const { about, text: line, own, handedOff } of lines) {
    if (about) {
      const part = await partOf(ctx, { intent: { ...intent, route: routeOfAction(ctx, about.action, intent.route.decidedBy, intent.route.ruleId) }, ...about, chosenBy: BY_RULES }, about.answer);
      // The run brought it to people itself, and says so in a line of its own.
      const { passOn: _done, ...rest } = part;
      replaceTold(ctx, part, rest);
      parts.push(rest);
    }
    if (line !== '' && (!about || own)) parts.push(text(ctx, intent, line, handedOff ? { status: 'handed_off' } : {}));
  }
  return parts;
}

/** The parts of a step of a run: what it said, what it asks, and where it stands when it did neither. */
async function partsOf(ctx: TurnContext, intent: Intent, met: Met, before?: Filling, bad?: string): Promise<Part[]> {
  if (met.state === 'gone') return [fixed(ctx, intent, 'staleConfirmation')];
  const title = localized(met.record?.flow.title ?? {}, ctx.locale) || (intent.route.action ? localized(intent.route.action.title, ctx.locale) || intent.route.action.id : '');
  const goesOn = (): Part => text(ctx, intent, say('runGoesOn', ctx.locale, { title }));
  // This turn may not step it. While nothing happened for the run, nothing goes on by itself either.
  if (met.state === 'standing' && (!met.record || (met.record.wait?.for === 'customer' && !lasts(met.record)))) return [fixed(ctx, intent, 'interrupted', { outcome: 'failed', status: 'failed', error: { code: ErrorCodes.UNAVAILABLE, message: publicMessageFor(ErrorCodes.UNAVAILABLE), retryable: false } })];
  if (met.state !== 'stepped') return [goesOn()];
  const said = await linesOf(ctx, intent, met.lines);
  const asked = met.record ? await questionOf(ctx, intent, met.record, met.asks, before, bad) : [];
  return said.length + asked.length > 0 ? [...said, ...asked] : [goesOn()];
}

/** The name of a run says which step of which turn began it, so that whoever takes the turn up finds it. */
const runIdOf = (key: string): string => `run_${key.replace(/[^a-z0-9]/gi, '_')}`;

/** Begins a run of a workflow, and steps it with the customer there. */
export async function beginRun(ctx: TurnContext, intent: Intent, flow: FlowView): Promise<Part[]> {
  const { customer } = ctx.request;
  const action = intent.route.action as ActionDef;
  if ((await consentTo(ctx, action)) !== 'given') return [await refuse(ctx, intent, action, 'consent', ErrorCodes.CONSENT_MISSING, action.minStrategyLevel)];
  if ((ctx.runs?.open.filter(({ record }) => record.waitsFor !== 'ended').length ?? 0) + (ctx.runs?.begun ?? 0) >= BOUNDS.openRuns) return [fixed(ctx, intent, 'runTooMany', { outcome: 'refused', status: 'refused', error: { code: ErrorCodes.RATE_LIMITED, message: publicMessageFor(ErrorCodes.RATE_LIMITED), retryable: false } })];
  // Before anything of it is written. The loader refuses such a workflow; a stored overlay may be older than that.
  if (!fitsRun(flow)) {
    await ctx.audit('runtime.run.refused', `workflow:${flow.id}`, { requestId: ctx.turnId, workflow: flow.id, reason: 'too_large' });
    return [text(ctx, intent, say('runTooLarge', ctx.locale, { title: localized(flow.title, ctx.locale) || flow.id }), { outcome: 'refused', status: 'refused', error: { code: ErrorCodes.UNAVAILABLE, message: publicMessageFor(ErrorCodes.UNAVAILABLE), retryable: false } })];
  }
  const first = stepOf(flow, flow.start);
  const subject = first?.kind === 'ask' ? subjectOf(ctx, flow, first) : undefined;
  const values = subject && intent.matcher ? fromHints(subject.action, subject.tool, intent.matcher, {}, ctx.when) : undefined;
  const met = await stepped(ctx, runIdOf, async (walkOf, key) => {
    const at = new Date(ctx.now()).toISOString();
    const packVersion = (await ctx.options.packs.packs(ctx.scope)).find(({ id }) => id === flow.pack)?.version ?? '';
    const record: RunRecord = {
      id: runIdOf(key), flow: { ...flow, packVersion }, customerId: customer.id as string, level: customer.authLevel, locale: ctx.locale, persons: personsIn(ctx.request), startedAt: at,
      at: flow.start, taken: 0, history: [], waitsFor: 'nobody', endedAt: '', values: {}, decisions: [], events: [], said: [], receipts: [],
    };
    await ctx.options.ledger.append(ctx.scope, { type: 'runtime.run.started', actor: { kind: 'customer', id: record.customerId }, subject: `run:${record.id}`, data: { workflow: flow.id, pack: flow.pack, version: packVersion, digest: flow.digest }, occurredAt: at });
    if (ctx.runs) ctx.runs.begun += 1;
    return walkOf({ held: await storeOf(ctx).create(ctx.scope, record, ctx.erasureStamp), ...(values ? { answer: { values } } : {}) });
  });
  return partsOf(ctx, intent, met);
}

const intentOf = (ctx: TurnContext, asking: Pick<RunAsking, 'action'>, sent = ''): Intent => {
  const action = ctx.view.actions.get(asking.action);
  return { text: sent, route: action ? routeOfAction(ctx, action) : { decidedBy: 'dialogue', confidence: 1 }, slots: {}, chosenBy: BY_RULES };
};

/** The yes of the customer to what was shown: to the action with its values, or to the question of the gateway. */
async function assent(ctx: TurnContext, asking: RunAsking): Promise<Part[]> {
  const met = await stepped(ctx, () => asking.run, async (walkOf) => {
    const found = await held(ctx, asking.run, ({ wait, sending }) => (asking.what === 'assent' ? wait?.what === 'assent' && wait.digest === asking.digest : wait?.what === 'presence' && sending !== undefined && sending.key === asking.key));
    if (typeof found === 'string') return found;
    const { wait, sending } = found.record;
    if (asking.what === 'assent') {
      const digest = asking.digest ?? '';
      const covers = wait?.covers ?? '';
      const walk = walkOf({ held: found, yes: digest });
      await walk.audit('runtime.run.assented', { covers, digest });
      await walk.save({ assent: { step: covers, digest, at: new Date(ctx.now()).toISOString() }, wait: undefined, waitsFor: 'nobody' });
      return walk;
    }
    const action = ctx.view.actions.get(sending?.action ?? '');
    const walk = walkOf({ held: found });
    // From here on whoever finds the run asks what became of it, and does not wait for an answer that was given.
    await walk.save({ wait: undefined, waitsFor: 'nobody' });
    walk.wrote = true;
    if (action) walk.answer = { outcome: await answerForRun(ctx, { token: asking.token ?? '', ...(asking.key === undefined ? {} : { key: asking.key }), action, level: action.minStrategyLevel, chosenBy: BY_RULES }, true) };
    return walk;
  });
  return partsOf(ctx, intentOf(ctx, asking), met);
}

/** Ends the run a question belongs to, because its customer wants no more of it. */
async function cancelled(ctx: TurnContext, asking: RunAsking): Promise<Met> {
  return stepped(ctx, () => asking.run, async (walkOf) => {
    const found = await held(ctx, asking.run, ({ wait }) => wait?.for === 'customer');
    if (typeof found === 'string') return found;
    const { sending } = found.record;
    const action = ctx.view.actions.get(sending?.action ?? '');
    const walk = walkOf({ held: found, answer: { cancel: true } });
    // The gateway is given the no, so that its receipt says what it was. Its key is closed whether or not it takes it.
    if (sending && action && asking.token !== undefined && sending.key === asking.key) {
      const answer = await answerForRun(ctx, { token: asking.token, key: sending.key, action, level: action.minStrategyLevel, chosenBy: BY_RULES }, false);
      if (answer.status === 'declined') await walk.save({ sending: undefined, receipts: [...walk.record.receipts, answer.receiptId] });
    }
    return walk;
  });
}

/**
 * What a message is to the question of a run. `parts`: it was the answer, and this is what came of
 * it. `first`: it is a message of its own, and this stands before the answer to it.
 */
export async function answerRun(ctx: TurnContext, sent: Sent, verdict: Verdict, cancels: boolean): Promise<{ readonly parts: readonly Part[] } | { readonly first: readonly Part[] }> {
  const asking = ctx.dialogue.asking as RunAsking;
  const intent = intentOf(ctx, asking, sent.text);
  const before = ctx.dialogue;
  ctx.dialogue = answered(before);
  if (verdict.as === 'answer' && verdict.accepted === true) return { parts: await assent(ctx, asking) };
  if (cancels || (verdict.as === 'answer' && verdict.accepted === false)) {
    const met = await cancelled(ctx, asking);
    if (met.state !== 'stepped') return { parts: await partsOf(ctx, intent, met) };
    const line = met.record && underWay(met.record) ? say('runEnded', ctx.locale, { title: localized(met.record.flow.title, ctx.locale) }) : say(asking.what === 'value' ? 'cancelled' : 'declined', ctx.locale);
    return { parts: [...(await linesOf(ctx, intent, met.lines)), text(ctx, intent, line)] };
  }
  const seen = await storeOf(ctx).read(ctx.scope, asking.run);
  if (verdict.as === 'answer' && seen && asking.filling) {
    const step = stepOf(seen.record.flow, asking.step);
    const subject = step && subjectOf(ctx, seen.record.flow, step);
    const continued = subject && continueFilling(ctx, sent, { ...subject, filling: asking.filling });
    if (continued && 'intent' in continued) return { parts: await valued(ctx, intent, asking, seen.record, continued) };
  }
  if (!seen || underWay(seen.record)) return { first: [] };
  const met = await cancelled(ctx, asking);
  return { first: met.state === 'stepped' && asking.what !== 'value' ? [fixed(ctx, intent, 'replaced')] : [] };
}

/** A value for the question of a run, or what was wrong with it. */
async function valued(ctx: TurnContext, intent: Intent, asking: RunAsking, record: RunRecord, { intent: { slots }, bad, filling }: Extract<ReturnType<typeof continueFilling>, { intent: Intent }>): Promise<Part[]> {
  const same = (one: RunRecord): boolean => one.wait?.what === 'value' && one.at === asking.step;
  if (bad !== undefined) return same(record) ? questionOf(ctx, intent, record, undefined, filling, bad) : partsOf(ctx, intent, { state: 'gone', lines: [] });
  const met = await stepped(ctx, () => asking.run, async (walkOf) => {
    const found = await held(ctx, asking.run, same);
    return typeof found === 'string' ? found : walkOf({ held: found, answer: { values: slots as JsonObject } });
  });
  return partsOf(ctx, intent, met, filling);
}

/** A run that waits for its customer, after the answer to something else: one, and only where nothing else is asked. */
export async function askWaiting(ctx: TurnContext): Promise<Part[]> {
  if (!ctx.runs || ctx.journal.resumed > 0 || ctx.mode !== 'normal' || !customerInPerson(ctx)) return [];
  const { mention, hidden } = ctx.runs;
  const waits = ({ record }: Held): boolean => record.said.length > 0 || (record.wait?.for === 'customer' && ctx.now() < record.wait.until);
  const others = mention && hidden.some(waits) ? [fixed(ctx, intentOf(ctx, { action: '' }), 'runSignIn')] : [];
  return [...others, ...(ctx.dialogue.question ? [] : await askShown(ctx, ctx.runs))];
}

async function askShown(ctx: TurnContext, runs: RunsOfTurn): Promise<Part[]> {
  for (const { record: { id } } of runs.shown) {
    const record = runs.told.has(id) ? undefined : (await storeOf(ctx).read(ctx.scope, id))?.record;
    if (record?.wait?.for !== 'customer' || ctx.now() >= record.wait.until || record.lease || !lasts(record)) continue;
    const flow = record.flow.steps.find(({ action }) => action !== undefined);
    const intent = intentOf(ctx, { action: flow?.action ?? '' });
    // Asked for with nobody there, it could not go on without them. Now it is requested anew.
    const parts = record.wait.what === 'presence'
      ? await partsOf(ctx, intent, await stepped(ctx, () => id, async (walkOf) => {
        const found = await held(ctx, id, ({ wait }) => wait?.what === 'presence');
        return typeof found === 'string' ? found : walkOf({ held: found });
      }))
      : await questionOf(ctx, intent, record);
    if (parts.length > 0) return [text(ctx, intent, say('stillOpen', ctx.locale, { title: localized(record.flow.title, ctx.locale) || record.flow.id })), ...parts];
  }
  return [];
}
