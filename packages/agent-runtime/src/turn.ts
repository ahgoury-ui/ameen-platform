/**
 * What one turn does with a message: what the way in found, then what `question.ts` says the
 * message is to the open question: its answer, or a new message. It runs inside the turn's record:
 * taken up again, it takes the same way and every recorded step gives its recorded answer.
 */
import { ErrorCodes, publicMessageFor, type ActionDef } from '@ameen/kernel';
import { gateOf, passOn } from './allowance.js';
import { basePart, cardFor, carryOutProposal, executeReads, executeWrite, partOf, prepare, withoutFilling, type Intent } from './act.js';
import { intentsOf } from './decompose.js';
import { continueFilling, routeOfAction, saidOf, type Said } from './dialogue.js';
import { answering, customerInPerson, type Answered } from './gate.js';
import { UNCLEAR_AT_MOST } from './heard.js';
import { toPerson } from './cases/talk.js';
import { approvedFor } from './knowledge.js';
import { say, sayings } from './messages.js';
import { openTexts } from './patterns.js';
import { answered, asksValue, digestOf, verdictOn, type Verdict } from './question.js';
import { reasonOf } from './reasons.js';
import { answerRun, askWaiting, beginRun, flowOf } from './runs/talk.js';
import { noteSignals } from './signals.js';
import { APPROVED_CONFIDENCE } from './strategies/fast.js';
import { pickStrategy, type Plan } from './strategies/index.js';
import { settled } from './strategies/strategy.js';
import { localized } from './text.js';
import { BY_CUSTOMER, BY_RULES, type Part, type Proposal, type TurnContext } from './types.js';

const NOWHERE: Intent = { text: '', route: { decidedBy: 'none', confidence: 0 }, slots: {}, chosenBy: BY_RULES };
const fixed = (ctx: TurnContext, id: Parameters<typeof say>[0], fields: Partial<Part> = {}): Part => basePart(NOWHERE, { outcome: 'answered', status: 'answered', text: say(id, ctx.locale), ...fields });
const open = (parts: readonly Part[]): boolean => parts.some(({ outcome }) => outcome === 'asked' || outcome === 'confirmation');

async function planOf(ctx: TurnContext, text: string): Promise<Plan> {
  if (sayings.greeting(text)) return { text, intents: [], saying: 'greeting' };
  if (sayings.thanks(text)) return { text, intents: [], saying: 'thanks' };
  const intents = await intentsOf(ctx, text);
  noteSignals(ctx, intents);
  const [only] = intents;
  // Rules and patterns come first: an approved answer is looked for only when they do not place the message.
  const approved = intents.length === 1 && only && !settled(only) ? await approvedFor(ctx, text) : undefined;
  return { text, intents, ...(approved && approved.confidence >= APPROVED_CONFIDENCE ? { approved } : {}) };
}

async function byStrategy(ctx: TurnContext, plan: Plan): Promise<Part[]> {
  const strategy = pickStrategy(ctx, plan);
  ctx.strategy = strategy.name;
  return strategy.run(ctx, plan);
}

/**
 * Requests of the same message that waited for the one just settled. They are read again as the
 * customer wrote them, so a write among them is shown and waits for its own yes.
 */
async function takeQueue(ctx: TurnContext): Promise<Part[]> {
  const texts = ctx.dialogue.queue;
  if (texts.length === 0 || ctx.dialogue.question) return [];
  ctx.dialogue = { ...ctx.dialogue, queue: [] };
  const intents: Intent[] = [];
  for (const text of texts) intents.push(...(await intentsOf(ctx, text)));
  return intents.length === 0 ? [] : byStrategy(ctx, { text: texts.join(' '), intents });
}

/** One request the dialogue held, with what is known now: asked further, or carried out. */
async function carry(ctx: TurnContext, intent: Intent, bad?: string): Promise<Part> {
  const prepared = await prepare(ctx, intent, 'L0', bad);
  if ('part' in prepared) return prepared.part;
  return prepared.ready.action.access === 'read' ? (await executeReads(ctx, [prepared.ready]))[0] as Part : executeWrite(ctx, prepared.ready);
}

/** A request that waited for a value, with the value, and then what waited behind it. */
async function goOn(ctx: TurnContext, intent: Intent, bad?: string): Promise<Part[]> {
  ctx.strategy = (intent.route.action as ActionDef).minStrategyLevel === 'L0' ? 'fast' : 'routed';
  const part = await carry(ctx, intent, bad);
  return open([part]) ? [part] : [part, ...(await takeQueue(ctx))];
}

/** A yes or a no from anyone but the customer in person. It changes nothing: the question stays as it was, for the customer to answer. */
async function notTheCustomer(ctx: TurnContext): Promise<Part> {
  await ctx.audit('runtime.confirmation.refused', `session:${ctx.sessionName}`, { requestId: ctx.turnId, reason: 'not_the_customer' });
  const error = { code: ErrorCodes.FORBIDDEN, message: publicMessageFor(ErrorCodes.FORBIDDEN), retryable: false };
  const reason = reasonOf(error, ctx.locale);
  ctx.fixed.add(reason);
  const action = ctx.view.actions.get(ctx.dialogue.question?.action ?? '');
  const title = action ? localized(action.title, ctx.locale) || action.id : '';
  return basePart(NOWHERE, { outcome: 'refused', status: 'refused', text: `${say('notAllowed', ctx.locale, { title })} ${reason}`, error });
}

/** The answer to the gateway's confirmation that waits. A yes is carried to the gateway only when the customer in person gives it. */
async function answerPending(ctx: TurnContext, accepted: boolean): Promise<Part> {
  const pending = ctx.dialogue.pending as NonNullable<TurnContext['dialogue']['pending']>;
  const action = ctx.view.actions.get(pending.action);
  const rest = answered(ctx.dialogue);
  ctx.tokens.push(pending.token);
  if (!action) {
    ctx.dialogue = rest;
    return fixed(ctx, 'staleConfirmation');
  }
  if (accepted && !customerInPerson(ctx)) return notTheCustomer(ctx);
  const intent: Intent = { text: '', route: routeOfAction(ctx, action), slots: {}, chosenBy: BY_RULES };
  const waiting = { token: pending.token, ...(pending.key === undefined ? {} : { key: pending.key }), action, level: pending.level, chosenBy: pending.chosenBy };
  const answer = (await ctx.journal.step('action.confirm', answering(ctx, waiting, accepted))) as unknown as Answered;
  // Held back by the mode or a ceiling: the question stays open, for when that has passed. A model that lost its pass is no such case.
  if (answer.status !== 'held' || answer.reason === 'model') ctx.dialogue = rest;
  return partOf(ctx, { intent, action, args: {}, level: pending.level, agentId: ctx.view.home(action.id)?.agent.id ?? 'agent', chosenBy: pending.chosenBy }, answer);
}

/** A yes to a write the runtime showed: the write as it was shown, checked as things stand now. */
async function carryProposal(ctx: TurnContext, proposal: Proposal, action: ActionDef): Promise<Part[]> {
  const route = routeOfAction(ctx, action, proposal.decidedBy, proposal.ruleId);
  if (proposal.text === undefined) return [await carryOutProposal(ctx, { text: '', route, slots: {}, chosenBy: proposal.chosenBy }, proposal.args, proposal.level)];
  // Only the action was shown. Its values are looked for in the message it came from, and asked for; a change with values is shown once more with them.
  const matcher = await ctx.texts?.part(proposal.text);
  // A model that has no pass only named it. The customer was asked whether that is what they want, and has said so: it is theirs now.
  const chosenBy = (proposal.chosenBy as Proposal['chosenBy'] | undefined)?.by === 'model' && !('pass' in proposal.chosenBy) ? BY_CUSTOMER : proposal.chosenBy;
  const intent: Intent = { text: proposal.text, ...(matcher ? { matcher } : {}), route, slots: {}, assent: true, chosenBy };
  // What was asked for is a workflow: now that it is wanted, a run of it begins.
  const flow = flowOf(ctx, intent);
  return flow ? beginRun(ctx, intent, flow) : [await carry(ctx, intent)];
}

/** The answer to a write the runtime showed and has not sent. */
async function answerProposal(ctx: TurnContext, accepted: boolean): Promise<Part[]> {
  const before = ctx.dialogue;
  const proposal = before.proposal as Proposal;
  const action = ctx.view.actions.get(proposal.action);
  // The yes is to what was shown: the action and the values the question was opened with.
  const same = action !== undefined && before.question?.digest === digestOf(ctx, 'proposal', action.id, proposal.args);
  if (!action || !same || !accepted) {
    ctx.dialogue = answered(before);
    return [action && same ? fixed(ctx, 'declined', { route: routeOfAction(ctx, action) }) : fixed(ctx, 'staleConfirmation')];
  }
  if (!customerInPerson(ctx)) return [await notTheCustomer(ctx)];
  ctx.dialogue = answered(before);
  const parts = await carryProposal(ctx, proposal, action);
  // Held back by the mode, a ceiling or consent, before anything was sent: the question stays as it was, for when that has passed.
  if (parts.some(({ held }) => held === true)) ctx.dialogue = before;
  return parts;
}

/** A yes or a no to what waits, and then what waited behind it. */
async function settle(ctx: TurnContext, accepted: boolean): Promise<Part[]> {
  ctx.strategy = 'confirmation';
  // The question is the customer's it was put to: nobody else answers it, with a yes or with a no.
  if (!customerInPerson(ctx) || ctx.dialogue.question?.customerId !== ctx.request.customer.id) return [await notTheCustomer(ctx)];
  const parts = ctx.dialogue.pending ? [await answerPending(ctx, accepted)] : await answerProposal(ctx, accepted);
  ctx.level = parts[0]?.level ?? ctx.level;
  return open(parts) || parts.some(({ status }) => status === 'refused') ? parts : [...parts, ...(await takeQueue(ctx))];
}

/** Another message came while a write waited for its yes: the write is given up, with everything that waited behind it. */
async function giveUp(ctx: TurnContext): Promise<Part> {
  const [part] = ctx.dialogue.pending ? [await answerPending(ctx, false)] : await answerProposal(ctx, false);
  ctx.dialogue = { ...answered(ctx.dialogue), queue: [] };
  return { ...(part as Part), text: say('replaced', ctx.locale) };
}

/** Something was spoken that is not certain enough for what it would be. Nothing is guessed: it is asked again, and after the second time a write that waits is given up. */
async function unclear(ctx: TurnContext): Promise<Part[]> {
  const { question } = ctx.dialogue;
  const times = (question?.unclear ?? 0) + 1;
  const none = { outcome: 'none' } as const;
  ctx.unclear = true;
  if (question) ctx.dialogue = { ...ctx.dialogue, question: { ...question, unclear: times } };
  if (!question || asksValue(ctx.dialogue)) return [fixed(ctx, times < UNCLEAR_AT_MOST ? 'heardBadly' : 'heardAgain', none)];
  if (times < UNCLEAR_AT_MOST) return [fixed(ctx, 'unclearYes', none)];
  // The question of a run has a time of its own, and what it asks belongs to the run.
  if (ctx.dialogue.asking) return [fixed(ctx, 'unclearPress', none)];
  return [{ ...(await giveUp(ctx)), text: say('unclearOver', ctx.locale) }];
}

/** A press on one of several requests that were offered. It says which request is meant, and is no yes to it: a write is shown first like any other. */
async function chosen(ctx: TurnContext, actionId: string): Promise<Part[]> {
  const action = ctx.view.actions.get(actionId);
  if (!action) return [fixed(ctx, 'nothingOpen')];
  return byStrategy(ctx, { text: '', intents: [{ text: '', route: routeOfAction(ctx, action), slots: {}, chosenBy: BY_RULES }] });
}

/** Writes down what the way in found. */
async function noteFindings(ctx: TurnContext): Promise<void> {
  const { cards, secrets, blocked } = ctx.findings;
  const subject = `session:${ctx.sessionName}`;
  if (cards > 0) await ctx.audit('runtime.guard.input', subject, { requestId: ctx.turnId, category: 'card_number', removed: cards });
  if (secrets > 0) await ctx.audit('runtime.guard.input', subject, { requestId: ctx.turnId, category: 'secret', removed: secrets });
  if (blocked !== undefined) await ctx.audit('runtime.guard.input', subject, { requestId: ctx.turnId, category: blocked });
}

/** Refuses a message the way in marked. */
function admitted(ctx: TurnContext): Part | undefined {
  const { blocked } = ctx.findings;
  if (blocked === undefined) return undefined;
  ctx.guard = blocked;
  return basePart(NOWHERE, { outcome: 'refused', status: 'refused', text: say('refusedInput', ctx.locale), error: { code: 'policy_denied', message: say('refusedInput', ctx.locale), retryable: false } });
}

/** A message that is no yes and no no: the value that was asked for, when `answers` says so, or a message of its own. */
async function asNewMessage(ctx: TurnContext, said: Said, text: string, parts: Part[], answers: boolean): Promise<Part[]> {
  if (said.press?.cancel || sayings.cancel(text)) {
    const had = ctx.dialogue.filling !== undefined || ctx.dialogue.queue.length > 0 || parts.length > 0;
    ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
    return parts.length > 0 ? parts : [fixed(ctx, had ? 'cancelled' : 'nothingOpen')];
  }
  if (said.press?.choose !== undefined) {
    ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
    return [...parts, ...(await chosen(ctx, said.press.choose))];
  }
  if (answers && ctx.dialogue.filling) {
    const continued = continueFilling(ctx, said);
    if ('intent' in continued) return [...parts, ...(await goOn(ctx, continued.intent, continued.bad))];
  }
  if (text.trim() !== '') {
    const gate = await gateOf(ctx, text);
    if (gate) return [...parts, 'away' in gate ? gate.away : await passOn(ctx, gate.passes, (intent) => carry(ctx, intent))];
  }
  // A message of its own: nothing of an earlier message waits behind it.
  ctx.dialogue = { ...withoutFilling(ctx), queue: [] };
  if (text.trim() === '') return parts.length > 0 ? parts : [fixed(ctx, 'nothingOpen')];
  return [...parts, ...(await byStrategy(ctx, await planOf(ctx, text)))];
}

/**
 * Says that a question of an earlier reply still waits, when this turn neither answered nor closed
 * it: the reply of this turn is then the one that leaves it open. A question that waits for a yes
 * is shown with its card again, so that a press still carries its id.
 */
function stillOpen(ctx: TurnContext, parts: readonly Part[]): Part[] {
  const { question, filling = ctx.dialogue.asking?.filling, proposal = ctx.dialogue.asking } = ctx.dialogue;
  const value = asksValue(ctx.dialogue);
  const action = question && question.turnId !== ctx.turnId ? ctx.view.actions.get(question.action) : undefined;
  if (!question || !action) return [];
  const intent: Intent = { text: '', route: routeOfAction(ctx, action), slots: {}, chosenBy: BY_RULES };
  // Whoever hears it has no card to look at: it is asked once more in full, with its values.
  const again = ctx.request.input.kind === 'text' && ctx.request.input.heard ? question.text : undefined;
  for (const line of again?.split('\n') ?? []) ctx.fixed.add(line);
  const text = again ?? say('stillOpen', ctx.locale, { title: localized(action.title, ctx.locale) || action.id });
  // Beside a refusal it is said and no more: the answer of the turn is the refusal.
  if (parts.length > 0 && parts.every(({ status }) => status === 'refused')) return [basePart(intent, { outcome: 'none', status: 'refused', text, ...(value ? {} : { ui: [cardFor(ctx, action, proposal?.args ?? {}, question)] }) })];
  if (value) return [basePart(intent, { outcome: 'asked', status: 'needs_input', text, ...(filling?.asked ? { askedSlot: filling.asked } : {}) })];
  return [basePart(intent, { outcome: 'confirmation', status: 'needs_confirmation', text, ui: [cardFor(ctx, action, proposal?.args ?? {}, question)] })];
}

/** The question of a run, or what was made of it, and then whatever else the message is. */
async function forRun(ctx: TurnContext, said: Said, verdict: Verdict): Promise<Part[]> {
  // The run is the customer's: nobody else answers for them, with a value, a yes or a no.
  if (!customerInPerson(ctx) || ctx.dialogue.question?.customerId !== ctx.request.customer.id) return [await notTheCustomer(ctx)];
  ctx.strategy = 'confirmation';
  const met = await answerRun(ctx, said, verdict, said.press?.cancel === true || sayings.cancel(said.text));
  if ('first' in met) {
    ctx.strategy = 'none';
    return asNewMessage(ctx, said, said.text, [...met.first], false);
  }
  return ctx.dialogue.question ? [...met.parts] : [...met.parts, ...(await takeQueue(ctx))];
}

/** What the message is to the open question, and what follows from that. */
async function taken(ctx: TurnContext, said: Said): Promise<Part[]> {
  const { text } = said;
  // A pressed value is matched like a typed one: the pack's hints for the slot read it too.
  const pressed = said.press?.slot !== undefined && said.press.value !== undefined && typeof said.press.value !== 'object' ? String(said.press.value) : undefined;
  ctx.texts = await openTexts(pressed ?? text, ctx.view.patterns, ctx.options.giveWay);
  const verdict = verdictOn(ctx, said);
  if (verdict.as === 'unclear') return unclear(ctx);
  // Neither changes anything: the question stays as it was.
  if (verdict.as === 'stale' || verdict.as === 'early') return [fixed(ctx, verdict.as === 'early' ? 'early' : ctx.dialogue.question ? 'staleConfirmation' : 'nothingOpen', { outcome: 'none' })];
  if (ctx.dialogue.asking) return forRun(ctx, said, verdict);
  if (verdict.as === 'answer' && verdict.accepted !== undefined) return settle(ctx, verdict.accepted);
  // Anything but a yes or a no while a write waits: the write is given up, and the message is taken as it is.
  const waits = ctx.dialogue.pending !== undefined || ctx.dialogue.proposal !== undefined;
  // Before what waits is given up for it: a request that is turned away leaves the question open.
  if (waits && text.trim() !== '' && !sayings.cancel(text)) {
    const gate = await gateOf(ctx, text);
    if (gate && 'away' in gate) return [gate.away];
  }
  return asNewMessage(ctx, said, text, waits ? [await giveUp(ctx)] : [], verdict.as === 'answer');
}

/** The parts of the turn's answer, in the order of what was asked. `aside`: the turn was not the assistant's to answer. */
export async function conduct(ctx: TurnContext): Promise<{ readonly parts: Part[]; readonly text: string; readonly aside?: true }> {
  await noteFindings(ctx);
  // Before any guard: a person may read what no model is given.
  const relayed = await toPerson(ctx);
  if (relayed) return { parts: relayed, text: '', aside: true };
  const refused = admitted(ctx);
  const said = saidOf(ctx);
  const parts = refused ? [refused] : await taken(ctx, said);
  const waits = parts.every(({ status }) => status === 'refused') ? [] : await askWaiting(ctx);
  return { parts: [...parts, ...stillOpen(ctx, parts), ...waits], text: refused ? '' : said.text };
}
