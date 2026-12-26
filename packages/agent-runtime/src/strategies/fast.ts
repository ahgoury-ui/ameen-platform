/**
 * L0, the fast path: no model at all. A fixed saying, an answer a person approved, or requests
 * that rules and patterns place at actions which may run at `L0`. It is also what is left when no
 * other strategy may run: it then asks which request is meant, or says that it cannot tell.
 */
import { carryOut, basePart, type Intent } from '../act.js';
import { asksAboutOwn, fromKnowledge, isQuestion } from '../knowledge.js';
import { say } from '../messages.js';
import { uiOfChoices } from '../render.js';
import { firstRead } from '../router.js';
import { localized } from '../text.js';
import type { Part, TurnContext } from '../types.js';
import { settled, type Strategy } from './strategy.js';

/** How sure an approved answer has to be to be given without anything else. */
export const APPROVED_CONFIDENCE = 0.8;
const MAX_CHOICES = 6;

/** What is said when nothing places a request: the choices of the agent it belongs to, or what the assistant can help with. */
export function unplaced(ctx: TurnContext, intent: Intent): Part {
  const { route } = intent;
  const pool = route.subAgent?.actions ?? route.agent?.subAgents.flatMap(({ actions }) => actions) ?? [];
  const choices = pool.flatMap((id) => ctx.view.actions.get(id) ?? []).slice(0, MAX_CHOICES).map((action) => ({ action: action.id, title: localized(action.title, ctx.locale) || action.id }));
  if (choices.length > 1) {
    const ui = uiOfChoices(choices, ctx.locale);
    return basePart(intent, { outcome: 'asked', status: 'needs_input', text: ui.fallbackText, ui: [ui] });
  }
  const topics = ctx.view.agents.map((agent) => localized(agent.title, ctx.locale)).filter((title) => title !== '').slice(0, 12).join(', ');
  // Where the tenant has documents they were asked, and hold nothing about this for this caller. That is said, and that a person can help.
  return basePart(intent, { outcome: 'none', status: 'answered', text: `${say(ctx.options.knowledge ? 'noSupport' : 'notUnderstood', ctx.locale)} ${say('topics', ctx.locale, { list: topics })}` });
}

/** A request that no pattern placed within its agent goes to the agent's first action when that is a read, as the previous platform did. */
export function byDefault(ctx: TurnContext, intent: Intent): Intent | Part {
  const first = intent.route.agent && !intent.route.ask ? firstRead(ctx.view, intent.route) : undefined;
  if (!first) return unplaced(ctx, intent);
  const { unsure: _settled, ...route } = intent.route;
  const subAgent = ctx.view.home(first.id)?.subAgent;
  return { ...intent, route: { ...route, action: first, ...(subAgent ? { subAgent } : {}) } };
}

/**
 * A request that belongs to an agent, whose action nothing placed: what the documents say about it
 * goes before a guess at an action. So it does before asking which action is meant, where a question was
 * put. Not where somebody asks about what is theirs: that only a tool can answer.
 */
export async function documentsFirst(ctx: TurnContext, intent: Intent): Promise<Intent | Part> {
  if (intent.route.ask) return (isQuestion(intent.text) && !asksAboutOwn(intent.text) ? await fromKnowledge(ctx, intent) : undefined) ?? unplaced(ctx, intent);
  if (!intent.route.agent) return (await fromKnowledge(ctx, intent)) ?? unplaced(ctx, intent);
  return (asksAboutOwn(intent.text) ? undefined : await fromKnowledge(ctx, intent)) ?? byDefault(ctx, intent);
}

export const fast: Strategy = {
  name: 'fast',
  level: 'L0',
  takes(ctx, plan) {
    if (plan.saying || plan.approved) return true;
    return plan.intents.length > 0 && plan.intents.every((intent) => settled(intent) && intent.route.action?.minStrategyLevel === 'L0' && intent.route.action.access === 'read') && ctx.options.wording !== 'model';
  },
  async run(ctx, plan) {
    const whole: Intent = plan.intents[0] ?? { text: plan.text, route: { decidedBy: 'none', confidence: 0 }, slots: {} };
    if (plan.saying) return [basePart(whole, { route: { decidedBy: 'none', confidence: 1 }, outcome: 'answered', status: 'answered', text: say(plan.saying === 'greeting' ? 'greeting' : 'welcome', ctx.locale) })];
    if (plan.approved) {
      const { approved } = plan;
      ctx.evidence.addText(approved.text);
      return [basePart(whole, { outcome: 'answered', status: 'answered', text: approved.text, ui: approved.ui, citations: [approved.citation] })];
    }
    const items: (Intent | Part)[] = [];
    for (const intent of plan.intents) items.push(settled(intent) ? intent : await documentsFirst(ctx, intent));
    return carryOut(ctx, items, 'L0');
  },
};
