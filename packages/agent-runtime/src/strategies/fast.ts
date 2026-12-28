/**
 * L0, the fast path: no model at all. A fixed saying, an answer a person approved, or requests
 * that rules and patterns place at actions which may run at `L0`. It is also what is left when no
 * other strategy may run: it then asks which request is meant, or says that it cannot tell.
 */
import { carryOut, basePart, type Intent } from '../act.js';
import { asksSomething, mayAskForChange } from '../cues.js';
import { fromKnowledge } from '../knowledge.js';
import { say } from '../messages.js';
import { uiOfChoices } from '../render.js';
import { actionsFor, firstRead } from '../router.js';
import { listed, localized } from '../text.js';
import { BY_RULES, type Part, type TurnContext } from '../types.js';
import { settled, type Strategy } from './strategy.js';

/** How sure an approved answer has to be to be given without anything else. */
export const APPROVED_CONFIDENCE = 0.8;
const MAX_CHOICES = 6;

/** What is said when nothing places a request: the choices of the agent it belongs to, or what the assistant can help with. What may be asked for and is not among them may be urgent, so a person is offered with both. */
export function unplaced(ctx: TurnContext, intent: Intent, nothingFound = false): Part {
  const { route } = intent;
  const choices = actionsFor(ctx.view, route).slice(0, MAX_CHOICES).map((action) => ({ action: action.id, title: localized(action.title, ctx.locale) || action.id }));
  if (choices.length > 1) {
    const ui = uiOfChoices(choices, ctx.locale);
    return basePart(intent, { outcome: 'asked', status: 'needs_input', text: mayAskForChange(intent.text) ? `${ui.fallbackText}\n${say('noneOfThese', ctx.locale)}` : ui.fallbackText, ui: [ui] });
  }
  return unknown(ctx, intent, nothingFound);
}

/** That there is no answer, and what the assistant can help with. Where a question was put to the documents and they hold nothing about it for this caller, that is said, and that a person can help. */
function unknown(ctx: TurnContext, intent: Intent, nothingFound: boolean): Part {
  const topics = listed(ctx.view.agents.map((agent) => localized(agent.title, ctx.locale)).filter((title) => title !== '').slice(0, 12), ctx.locale);
  return basePart(intent, { outcome: 'none', status: 'answered', text: `${nothingFound ? say('noSupport', ctx.locale) : `${say('notUnderstood', ctx.locale)} ${say('staffCan', ctx.locale)}`} ${say('topics', ctx.locale, { list: topics })}` });
}

/** A request that no pattern placed within its agent goes to the agent's first action when that is a read, as the previous platform did. */
export function byDefault(ctx: TurnContext, intent: Intent, nothingFound = false): Intent | Part {
  const first = intent.route.agent && !intent.route.ask && !intent.route.noDefault ? firstRead(ctx.view, intent.route) : undefined;
  if (!first) return unplaced(ctx, intent, nothingFound);
  const { unsure: _settled, ...route } = intent.route;
  const subAgent = ctx.view.home(first.id)?.subAgent;
  return { ...intent, route: { ...route, action: first, ...(subAgent ? { subAgent } : {}) } };
}

/**
 * A request whose action nothing placed: what the documents say goes before a guess at an action and
 * before asking which one is meant, when it is a question they may answer at all (asking.ts).
 * `none`: a model has said that no action fits. For a question the documents hold nothing about,
 * that is the answer; a list of actions it did not ask for is none.
 */
export async function documentsFirst(ctx: TurnContext, intent: Intent, none = false): Promise<Intent | Part> {
  const looked = await fromKnowledge(ctx, intent);
  if (typeof looked === 'object') return looked;
  if (none && looked === 'nothing' && asksSomething(intent.text)) return unknown(ctx, intent, true);
  return byDefault(ctx, intent, looked === 'nothing');
}

export const fast: Strategy = {
  name: 'fast',
  level: 'L0',
  takes(ctx, plan) {
    if (plan.saying || plan.approved) return true;
    return plan.intents.length > 0 && plan.intents.every((intent) => settled(intent) && intent.route.action?.minStrategyLevel === 'L0' && intent.route.action.access === 'read') && ctx.options.wording !== 'model';
  },
  async run(ctx, plan) {
    const whole: Intent = plan.intents[0] ?? { text: plan.text, route: { decidedBy: 'none', confidence: 0 }, slots: {}, chosenBy: BY_RULES };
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
