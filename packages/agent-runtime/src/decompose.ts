/**
 * A message that holds several requests is divided where it says "and", "then" or "also", or has a
 * semicolon (a full stop does not divide: it also ends an abbreviation and a figure), but only when
 * every piece is a request the packs' rules and patterns can place by themselves. Otherwise it
 * stays one request. All pieces together are matched within the same length as one message.
 */
import type { Intent } from './act.js';
import { cueOf } from './cues.js';
import type { Matcher } from './patterns.js';
import { readWithin, routeByData, type Route } from './router.js';
import type { TurnContext } from './types.js';

const JOINTS = /\s*(?:[;؛]|,\s*(?:and\s+)?then\b|\band then\b|\band also\b|\bthen\b|\balso\b|\band\b|\bplus\b|&|(?<![\p{L}])(?:ثم|وكذلك|وأيضا|وأيضاً)(?![\p{L}])|\s+و(?=[\p{L}]))\s*/giu;

export function piecesOf(text: string, most: number): string[] {
  const pieces = text.split(JOINTS).map((piece) => piece.trim()).filter((piece) => piece !== '');
  return pieces.length >= 2 && pieces.length <= most ? pieces : [];
}

const placed = (route: Route): boolean => route.action !== undefined && route.unsure === undefined && route.decidedBy !== 'none';

/**
 * Where a text goes by the packs' rules and patterns. A text that says not to do something, asks
 * about something, tells what happened or asks to be shown something is never placed at an action
 * that changes anything by the weight of patterns: what it is about stays known, which action it
 * means is left open, and a text that says not to is placed nowhere. Where a rule of a pack
 * places such a text at a change, the customer is first asked whether they want it.
 */
export function routeOfText(ctx: TurnContext, matcher: Matcher): Route {
  const route = routeByData(ctx.view, matcher);
  // An agent without an action: such a text is not sent to the agent's first action for want of a better one. The customer is asked.
  if (route.agent && route.action === undefined && route.unsure === 'action' && cueOf(matcher.text) !== undefined) return { ...route, ask: true };
  const cue = route.action?.access === 'write' ? cueOf(matcher.text) : undefined;
  if (cue === undefined) return route;
  // A rule of a pack places a text on purpose, whatever its form. The place stays, and the customer is asked whether that is what they want.
  if (route.decidedBy === 'rule' && cue !== 'negated') return { ...route, tentative: true };
  if (cue === 'negated' || !route.agent) return { decidedBy: 'none', confidence: 0, unsure: 'agent' };
  const read = readWithin(ctx.view, route.agent, matcher);
  const subAgent = read ? ctx.view.home(read.action.id)?.subAgent : undefined;
  if (read && subAgent) return { agent: route.agent, subAgent, action: read.action, decidedBy: 'score', confidence: Math.min(route.confidence, read.confidence), readsOnly: true };
  return { agent: route.agent, decidedBy: route.decidedBy, ...(route.ruleId ? { ruleId: route.ruleId } : {}), confidence: route.confidence, unsure: 'action', readsOnly: true, ask: true };
}

/** A piece that is no request by itself may share the first word of the first piece ("pay A and B") or the last word of the last ("A and B bills"). */
async function placeOf(ctx: TurnContext, piece: string, pieces: readonly string[]): Promise<{ matcher: Matcher; route: Route } | undefined> {
  const [lead] = (pieces[0] ?? '').split(/\s+/);
  const tail = (pieces.at(-1) ?? '').split(/\s+/).at(-1);
  const forms = [piece, ...(lead && piece !== pieces[0] ? [`${lead} ${piece}`] : []), ...(tail && piece !== pieces.at(-1) ? [`${piece} ${tail}`] : [])];
  for (const form of forms) {
    const matcher = await ctx.texts?.part(form);
    if (!matcher) return undefined;
    const route = routeOfText(ctx, matcher);
    if (placed(route)) return { matcher, route };
  }
  return undefined;
}

/** The requests of a message, in the order they were said: one, or several when each piece can be placed. */
export async function intentsOf(ctx: TurnContext, text: string): Promise<Intent[]> {
  const whole = (await ctx.texts?.part(text)) ?? ctx.texts?.whole;
  if (!whole) return [];
  const single: Intent = { text, matcher: whole, route: routeOfText(ctx, whole), slots: {} };
  const pieces = piecesOf(whole.text, ctx.limits.maxIntents);
  if (pieces.length === 0) return [single];
  const intents: Intent[] = [];
  for (const piece of pieces) {
    const place = await placeOf(ctx, piece, pieces);
    if (!place) return [single];
    intents.push({ text: place.matcher.text, matcher: place.matcher, route: place.route, slots: {} });
  }
  return intents;
}
