/**
 * A message that holds several requests is divided where it says "and" or "then", but only when
 * every piece is a request the packs' rules and patterns can place by themselves. Otherwise it
 * stays one request. All pieces together are matched within the same length as one message.
 */
import type { Intent } from './act.js';
import type { Matcher } from './patterns.js';
import { routeByData, type Route } from './router.js';
import type { TurnContext } from './types.js';

const JOINTS = /\s*(?:[;؛]|,\s*(?:and\s+)?then\b|\band then\b|\band also\b|\bthen\b|\balso\b|\band\b|\bplus\b|&|(?<![\p{L}])(?:ثم|وكذلك|وأيضا|وأيضاً)(?![\p{L}])|\s+و(?=[\p{L}]))\s*/giu;

export function piecesOf(text: string, most: number): string[] {
  const pieces = text.split(JOINTS).map((piece) => piece.trim()).filter((piece) => piece !== '');
  return pieces.length >= 2 && pieces.length <= most ? pieces : [];
}

const placed = (route: Route): boolean => route.action !== undefined && route.unsure === undefined && route.decidedBy !== 'none';

async function routed(ctx: TurnContext, matcher: Matcher): Promise<Route> {
  await matcher.prepare(ctx.view.routingPatterns);
  return routeByData(ctx.view, matcher);
}

/** A piece that is no request by itself may share the first word of the first piece ("pay A and B") or the last word of the last ("A and B bills"). */
async function placeOf(ctx: TurnContext, piece: string, pieces: readonly string[]): Promise<{ matcher: Matcher; route: Route } | undefined> {
  const [lead] = (pieces[0] ?? '').split(/\s+/);
  const tail = (pieces.at(-1) ?? '').split(/\s+/).at(-1);
  const forms = [piece, ...(lead && piece !== pieces[0] ? [`${lead} ${piece}`] : []), ...(tail && piece !== pieces.at(-1) ? [`${piece} ${tail}`] : [])];
  for (const form of forms) {
    const matcher = ctx.texts?.part(form);
    if (!matcher) return undefined;
    const route = await routed(ctx, matcher);
    if (placed(route)) return { matcher, route };
  }
  return undefined;
}

/** The requests of a message, in the order they were said: one, or several when each piece can be placed. */
export async function intentsOf(ctx: TurnContext, text: string): Promise<Intent[]> {
  const whole = ctx.texts?.part(text) ?? ctx.texts?.whole;
  if (!whole) return [];
  const single: Intent = { text, matcher: whole, route: await routed(ctx, whole), slots: {} };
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
